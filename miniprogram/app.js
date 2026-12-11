App({
  globalData: { cloudEnv: '' },
  onLaunch() {
    if (wx.cloud) wx.cloud.init({ ...(this.globalData.cloudEnv ? { env: this.globalData.cloudEnv } : {}), traceUser: true });
  }
});
