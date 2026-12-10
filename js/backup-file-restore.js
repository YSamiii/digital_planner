/* Full JSON backup validation and staged restore. v0.24.4 production.
   No writes happen during inspection or preflight. Incoming IndexedDB IDs
   are append-only; conflicting existing IDs are rejected, never overwritten. */
(function(root){
  'use strict';
  const isObject=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
  const clone=value=>JSON.parse(JSON.stringify(value));
  const stable=value=>JSON.stringify(value,(_key,item)=>isObject(item)?Object.fromEntries(Object.keys(item).sort().map(key=>[key,item[key]])):item);
  function validateBackup(input){
    const errors=[];
    if(!isObject(input)||!isObject(input.state))return {ok:false,errors:['请选择从 Handbook Journal「导出完整备份」生成的 JSON 文件（必须包含 state）。']};
    const state=input.state;
    if(Number(state.schemaVersion)!==12)errors.push('备份数据版本不是 schema 12，无法直接安全恢复。');
    const requiredArrays=['entries','customBlocks','legacyJournalRecords','fiveYearQuestions','favorites','customTemplates','challenges','noSpendChallenges','twelveWeekYears','subscriptions','wishlists'];
    const requiredObjects=['months','weeks','long','projects','dailyBlocks','dailyBlockMeta','legacyImportTombstones','importProvenance','orders','inventory','settings'];
    if(requiredArrays.some(key=>!Array.isArray(state[key]))||requiredObjects.some(key=>!isObject(state[key]))||!Array.isArray(state.orders?.items)||!Array.isArray(state.inventory?.items))errors.push('备份缺少完整的 schema 12 日记、计划、订单、库存或 Challenge 数据结构。');
    const media=input.media,legacy=input.legacyJournalPayloads,provenance=input.importProvenancePayloads;
    if(!Array.isArray(media)||!Array.isArray(legacy)||!Array.isArray(provenance))errors.push('备份缺少附件或历史日记 payload 清单；请提供完整 JSON，而非单独的 state 导出。');
    const collections=[['media',media],['legacyJournalPayloads',legacy],['importProvenancePayloads',provenance]];
    for(const [key,records] of collections){
      if(!Array.isArray(records))continue;
      const seen=new Set();
      for(const record of records){
        if(!isObject(record)||typeof record.id!=='string'||!record.id.trim()||seen.has(record.id)){errors.push(key+' 中存在无效或重复的 ID。');break;}
        seen.add(record.id);
        if(key==='media'&&(typeof record.data!=='string'||record.data.length%4!==0||!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(record.data))){errors.push('备份包含无效的图片／附件 Base64 数据。');break;}
      }
    }
    if(Array.isArray(legacy)){
      const ids=new Set(legacy.map(row=>row?.id));
      if(Array.isArray(state.legacyJournalRecords)&&state.legacyJournalRecords.some(row=>row?.payloadRef&&!ids.has(row.payloadRef)))errors.push('历史日记引用的 payload 在备份中缺失。');
    }
    const provenanceRef=state.importProvenance?.one_line_a_day?.payloadRef;
    if(provenanceRef&&Array.isArray(provenance)&&!provenance.some(row=>row?.id===provenanceRef))errors.push('One Line 导入来源 payload 在备份中缺失。');
    if(Array.isArray(legacy)&&Array.isArray(provenance)){
      const seen=new Set(legacy.map(row=>row.id));
      if(provenance.some(row=>seen.has(row.id)))errors.push('历史日记与导入来源 payload 的 ID 冲突。');
    }
    const counts={entries:state.entries?.length||0,dailyDays:Object.keys(state.dailyBlocks||{}).length,legacy:state.legacyJournalRecords?.length||0,orders:state.orders?.items?.length||0,inventory:state.inventory?.items?.length||0,challenges:state.challenges?.length||0,media:media?.length||0,payloads:(legacy?.length||0)+(provenance?.length||0)};
    return {ok:errors.length===0,errors,backup:{state,media,legacy,provenance},metadata:{exportedAt:input.exportedAt||'',appVersion:input.appVersion||'',schemaVersion:Number(state.schemaVersion),counts}};
  }
  async function restoreBackup(input,api){
    const checked=validateBackup(input);
    if(!checked.ok)throw new Error(checked.errors.join(' '));
    if(api.isSafeMode?.())throw new Error('当前处于数据安全模式，禁止导入。');
    const {state:incoming,media,legacy,provenance}=checked.backup;
    const canonicalStart=api.canonical();
    if(!canonicalStart)throw new Error('现有数据尚未安全保存，停止恢复。');
    if(Object.prototype.hasOwnProperty.call(api,'expectedCanonical')&&api.expectedCanonical!==canonicalStart)throw new Error('选择备份后当前数据发生变化，请重新选择备份。');
    const current=api.state();
    if(Number(current?.schemaVersion)!==12)throw new Error('现有数据版本不符合要求。');
    // Preflight all conflicts before creating a protection snapshot or modifying data.
    const existingMedia=await api.media.exportForBackup();
    const mediaById=new Map(existingMedia.map(row=>[row.id,row]));
    const pendingMedia=[];
    for(const row of media){
      const old=mediaById.get(row.id);
      if(old&&((old.data!==row.data)||(old.mime!==row.mime)))throw new Error('附件 ID 冲突：'+row.id+'。未修改现有数据。');
      if(!old)pendingMedia.push(row);
    }
    const pendingPayload=[];
    for(const row of [...legacy,...provenance]){
      const old=await api.payloadStore.get(row.id);
      if(old&&stable(old)!==stable(row))throw new Error('历史 payload ID 冲突：'+row.id+'。未修改现有数据。');
      if(!old)pendingPayload.push(row);
    }
    if(api.canonical()!==canonicalStart)throw new Error('检查期间当前数据发生变化，请重新选择备份。');
    const protectedSnapshot=await api.protect();
    if(!protectedSnapshot?.snapshotId)throw new Error('恢复前保护快照没有创建成功。');
    const protectedState=clone(api.state());
    const canonicalProtected=api.canonical();
    if(!canonicalProtected)throw new Error('恢复前保护状态未安全落盘。');
    let canonicalChanged=false,plannedCanonical='';
    try{
      if(api.canonical()!==canonicalProtected)throw new Error('恢复期间检测到其他数据修改。');
      if(pendingMedia.length)await api.media.restoreFromBackup(pendingMedia);
      for(const row of pendingPayload){await api.payloadStore.put(row);}
      for(const row of pendingPayload){const stored=await api.payloadStore.get(row.id);if(stable(stored)!==stable(row))throw new Error('历史 payload 写入后校验失败。');}
      if(pendingMedia.length){
        const readBack=await api.media.exportForBackup();
        const map=new Map(readBack.map(row=>[row.id,row]));
        for(const row of pendingMedia){const actual=map.get(row.id);if(!actual||actual.data!==row.data||actual.mime!==row.mime)throw new Error('附件写入后校验失败：'+row.id);}
      }
      if(api.canonical()!==canonicalProtected)throw new Error('恢复期间其他页面修改了手帐数据。');
      const target=clone(incoming);
      target.settings=isObject(target.settings)?target.settings:{};
      const oldProtection=protectedState.settings?.autoProtection||{};
      target.settings.autoProtection={...(isObject(target.settings.autoProtection)?target.settings.autoProtection:{}),snapshots:clone(oldProtection.snapshots||[]),lastKnownHealthySnapshotId:oldProtection.lastKnownHealthySnapshotId||''};
      plannedCanonical=JSON.stringify(target);
      const committed=await api.commit(target);
      if(!committed?.ok)throw new Error(committed?.message||'恢复数据保存失败。');
      canonicalChanged=true;
      const persisted=JSON.parse(api.canonical()||'null');
      if(!persisted||stable(persisted)!==stable(target))throw new Error('恢复后的完整数据回读不一致。');
      return {ok:true,metadata:checked.metadata,snapshotId:protectedSnapshot.snapshotId,addedMedia:pendingMedia.length,addedPayloads:pendingPayload.length};
    }catch(error){
      let rollbackError=null;
      // Never revert a concurrent write from another tab.
      const liveCanonical=api.canonical();
      if((!canonicalChanged&&liveCanonical!==canonicalProtected)||(canonicalChanged&&liveCanonical!==plannedCanonical)){
        throw new Error('恢复已停止：'+error.message+'。恢复期间其他页面修改了已保存数据；为避免覆盖新记录，没有执行强制回滚。请重新打开 App 核查。');
      }
      if(canonicalChanged){
        try{const reverted=await api.commit(protectedState);if(!reverted?.ok||api.canonical()!==JSON.stringify(protectedState))throw new Error(reverted?.message||'状态回滚回读失败。');}
        catch(failure){rollbackError=failure;}
      }else api.resetRuntime?.(protectedState);
      if(!rollbackError){
        try{
          for(const row of pendingMedia)await api.media.remove(row.id);
          for(const row of pendingPayload)await api.payloadStore.remove(row.id);
        }catch(failure){rollbackError=failure;}
      }
      if(rollbackError)throw new Error('恢复失败：'+error.message+'。自动回滚未能完全验证；已保留恢复前保护快照，禁止继续导入。'+rollbackError.message);
      throw new Error('恢复已取消，原有数据保留：'+error.message);
    }
  }
  root.JournalModules=root.JournalModules||{};
  root.JournalModules.backupFileRestore={validateBackup,restoreBackup};
  if(typeof module!=='undefined'&&module.exports)module.exports={validateBackup,restoreBackup};
})(typeof window!=='undefined'?window:globalThis);
