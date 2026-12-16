const base = require('../package.json').build
module.exports = {
  ...base,
  win: { target: 'zip', artifactName: 'DMApp-${version}-windows-x64.zip', signAndEditExecutable: false },
  extraResources: [
    { from: 'assistant/stt_sidecar.py', to: 'assistant/stt_sidecar.py' },
    { from: 'assistant/windows_capture.py', to: 'assistant/windows_capture.py' },
    { from: 'build/windows-runtime/python', to: 'assistant/python' },
    { from: 'build/windows-runtime/models', to: 'assistant/models' },
    { from: 'build/windows-runtime/poppler', to: 'tools/poppler' }
  ]
}
