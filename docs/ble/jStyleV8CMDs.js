// JStyle V8 (bracelet, no display) commands, from the V8 Android SDK 8.0 (DeviceConst.java) and V8.xlsx
export default {
    getDeviceVersion: 0x27,
    getBatteryLevel: 0x13, // reply has level (byte 1), charging state (byte 2) and voltage (bytes 3-4, little endian)
    getTime: 0x41, // reply also has week day (byte 7) and MTU (byte 8)
    setTime: 0x01,
    getUserProfile: 0x42,
    setUserProfile: 0x02,
    clearData: 0x61,
    getDailyActivitySummaryHistory: 0x51,
    getDetailedActivityHistory: 0x52,
    getDetailedHRHistory: 0x54,
    getHRHistory: 0x55,
    getName: 0x3e,
    getMACAddress: 0x22,
    setAutoMode: 0x2a,
    getAutoMode: 0x2b,
    getHRVHistory: 0x56,
    getTemperatureHistory: 0x62, // V8 has no 0x65 (2025 axillary temperature), same 11-byte record
    getSPO2History: 0x66,
    getSleeepHistory: 0x53,
    getDetailedSleepHistory: 0x6b, // V8 only: per-minute sleep stages + activity, 130-byte records
    getPPIHistory: 0x63, // V8 only: pulse-to-pulse intervals, one variable-length record per packet
    measurement: 0x28, // on-demand measurement: type 1 = HRV, 2 = HR, 3 = SpO2, 4 = ECG, with duration in bytes 4-5
    realTime: 0x09, // real-time mode (SDK RealTimeStep): streams steps, HR, temperature, SpO2; needed by the HR / SpO2 measurement
    ecgStream: 0x07, // enables / carries the live ECG samples (called PPG / setECGRealtimeDuringHRVEnabled in the SDK)
    ppgMode: 0x78, // blood glucose test (SDK ppgWithMode): 1 start, 2 result, 3 stop, 4 progress, 5 exit
    ppgData: 0x3a // raw PPG samples sent during the blood glucose test
}
