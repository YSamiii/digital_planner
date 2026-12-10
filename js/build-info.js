(() => {
  const info = Object.freeze({
    appVersion: '0.24.4',
    build: 'v0.24.4-full-backup-restore-candidate-20261210',
    label: 'Full Backup Restore Candidate',
    assetVersion: '0244fullbackuprestorecandidate-20261210'
  });
  window.JOURNAL_BUILD_INFO = info;
  window.applyJournalBuildMarker = () => {
    window.APP_VERSION = info.appVersion;
    window.JOURNAL_BUILD = info.build;
    document.documentElement.dataset.build = info.build;
    document.documentElement.dataset.runtimeBuild = info.build;
    return info.build;
  };
  window.applyJournalBuildMarker();
})();