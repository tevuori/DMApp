module.exports = {
  app: {
    getPath() {
      return process.env.DMAPP_TEST_USERDATA || '/tmp/dmapp-test-userdata'
    }
  }
}
