// No assertion payloads, traces, URLs with query strings, tokens, or row values.
module.exports = class SafeReporter {
  counts = { passed: 0, failed: 0, timedOut: 0, skipped: 0, interrupted: 0 };
  onTestEnd(test, result) {
    this.counts[result.status]++;
    console.log(`${result.status.toUpperCase()} ${test.location.file.split(/[\\/]/).pop()}:${test.location.line}`);
    if (result.status !== 'passed') {
      for (const error of result.errors) {
        const message = error.message || '';
        const category = message.includes('Timeout') || message.includes('timeout') ? 'timeout'
          : message.includes("Executable doesn't exist") ? 'browser executable unavailable'
          : message.includes('Missing required environment') ? 'missing test environment'
          : 'assertion or request failure';
        console.log(`Failure category: ${category}`);
        const http = message.match(/\bHTTP (?:response status )?([45]\d{2})(?: \(([0-9A-Z]{5}|PGRST\d{3})(?:, missing column ((?:work|meeting|personal)_memo_(?:version|mutation)))?\))?/);
        if (http) console.log(`Failure HTTP: ${http[1]}${http[2] ? ` code=${http[2]}` : ''}${http[3] ? ` column=${http[3]}` : ''}`);
        const location = (error.stack || '').match(/([a-z-]+\.spec\.ts):(\d+):(\d+)/);
        if (location) console.log(`Failure source: ${location[1]}:${location[2]}`);
      }
    }
  }
  onError(error) {
    const message = error.message || '';
    console.log(`Runner error: ${message.includes('webServer') ? 'web server startup' : 'configuration or infrastructure'}`);
  }
  onEnd(result) {
    const { passed, failed, timedOut, skipped, interrupted } = this.counts;
    console.log(`Browser suite: ${result.status} (${passed} passed, ${failed + timedOut + interrupted} failed, ${skipped} skipped)`);
  }
};
