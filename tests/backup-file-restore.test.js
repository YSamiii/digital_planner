const test=require('node:test');
const assert=require('node:assert/strict');
const {validateBackup,restoreBackup}=require('../js/backup-file-restore.js');
const clone=v=>JSON.parse(JSON.stringify(v));
const schema=()=>({schemaVersion:12,entries:[{id:'old'}],months:{},weeks:{},long:{},projects:{},customBlocks:[],dailyBlocks:{'2026-12-10':{}},dailyBlockMeta:{},legacyJournalRecords:[],legacyImportTombstones:{},fiveYearQuestions:[],favorites:[],customTemplates:[],challenges:[],noSpendChallenges:[],twelveWeekYears:[],subscriptions:[],wishlists:[],importProvenance:{},orders:{items:[]},inventory:{items:[]},settings:{autoProtection:{snapshots:[]}}});
const pkg=()=>({version:12,backupVersion:2,appVersion:'0.24.3',exportedAt:'2026-12-10T00:00:00Z',state:{...schema(),entries:[{id:'new'}]},media:[{id:'photo-1',mime:'text/plain',data:'YQ=='}],legacyJournalPayloads:[],importProvenancePayloads:[]});
function fixture(opts={}){
 let current=schema(),canonical=JSON.stringify(current),protectedCount=0;
 const media=new Map(opts.media||[]),payloads=new Map(opts.payloads||[]);
 const api={
  isSafeMode:()=>!!opts.safeMode,canonical:()=>canonical,state:()=>clone(current),
  media:{async exportForBackup(){return [...media.values()].map(clone);},async restoreFromBackup(rows){for(const row of rows){media.set(row.id,clone(row));if(opts.concurrentWrite){current={...current,entries:[{id:'other-tab'}]};canonical=JSON.stringify(current);}if(opts.mediaFailure)throw Error('quota');}},async remove(id){media.delete(id)}},
  payloadStore:{async get(id){return clone(payloads.get(id)||null);},async put(row){payloads.set(row.id,clone(row));},async remove(id){payloads.delete(id);}},
  async protect(){protectedCount++;const row={snapshotId:'s-'+protectedCount};current.settings.autoProtection.snapshots.push(row);canonical=JSON.stringify(current);return row;},
  async commit(next){if(opts.saveFailure)return {ok:false,message:'quota'};current=clone(next);canonical=JSON.stringify(next);return {ok:true};},
  resetRuntime(next){current=clone(next);}
 };
 return {api,media,payloads,peek:()=>clone(current),protectedCount:()=>protectedCount};
}
test('valid full export previews all sections',()=>{const out=validateBackup(pkg());assert.equal(out.ok,true);assert.equal(out.metadata.counts.media,1);assert.equal(out.metadata.counts.entries,1)});
test('rejects partial state export, wrong schema, bad base64, duplicate IDs',()=>{
 const x=pkg();delete x.state;assert.equal(validateBackup(x).ok,false);
 const y=pkg();y.state.schemaVersion=999;assert.equal(validateBackup(y).ok,false);
 const z=pkg();z.media[0].data='bad';assert.equal(validateBackup(z).ok,false);
 const q=pkg();q.media.push(q.media[0]);assert.equal(validateBackup(q).ok,false);
 const malformed=pkg();malformed.state.legacyJournalRecords=null;assert.equal(validateBackup(malformed).ok,false);
});
test('referenced compact historical payload must be present',()=>{const x=pkg();x.state.legacyJournalRecords=[{payloadRef:'missing'}];assert.equal(validateBackup(x).ok,false);});
test('rejects incomplete schema 12 state before it reaches the app renderer',()=>{const x=pkg();delete x.state.months;assert.equal(validateBackup(x).ok,false);});
test('detect media collision before touching any data',async()=>{const x=fixture({media:[['photo-1',{id:'photo-1',mime:'text/plain',data:'Yg=='}]]});await assert.rejects(restoreBackup(pkg(),x.api),/附件 ID 冲突/);assert.equal(x.protectedCount(),0);assert.deepEqual(x.peek().entries,[{id:'old'}]);});
test('stale preview selection is rejected before protection or writes',async()=>{const x=fixture();x.api.expectedCanonical='stale-selection';await assert.rejects(restoreBackup(pkg(),x.api),/选择备份后当前数据发生变化/);assert.equal(x.protectedCount(),0);assert.deepEqual(x.peek().entries,[{id:'old'}]);assert.equal(x.media.size,0);});
test('successful restore preserves pre-restore snapshot and imports new media',async()=>{const x=fixture();const out=await restoreBackup(pkg(),x.api);assert.equal(out.ok,true);assert.deepEqual(x.peek().entries,[{id:'new'}]);assert.equal(x.peek().settings.autoProtection.snapshots[0].snapshotId,'s-1');assert.equal(x.media.has('photo-1'),true);});
test('quota failure rolls back appended media and preserves original state + snapshot',async()=>{const x=fixture({saveFailure:true});await assert.rejects(restoreBackup(pkg(),x.api),/原有数据保留/);assert.deepEqual(x.peek().entries,[{id:'old'}]);assert.equal(x.media.has('photo-1'),false);assert.equal(x.protectedCount(),1);});
test('media write failure rolls back partial appends',async()=>{const x=fixture({mediaFailure:true});await assert.rejects(restoreBackup(pkg(),x.api),/原有数据保留/);assert.equal(x.media.size,0);assert.deepEqual(x.peek().entries,[{id:'old'}]);});
test('payload id collision is rejected before protection snapshot',async()=>{const x=pkg();x.legacyJournalPayloads=[{id:'payload-A',data:'new'}];const f=fixture({payloads:[['payload-A',{id:'payload-A',data:'other'}]]});await assert.rejects(restoreBackup(x,f.api),/历史 payload ID 冲突/);assert.equal(f.protectedCount(),0);});

test('concurrent tab change is not overwritten during failed restore',async()=>{const x=fixture({concurrentWrite:true});await assert.rejects(restoreBackup(pkg(),x.api),/没有执行强制回滚/);assert.deepEqual(x.peek().entries,[{id:'other-tab'}]);});
