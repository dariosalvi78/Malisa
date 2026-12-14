import { BLEDevice } from "./bledevice.js"
import CMDS from './jStyleV8CMDs.js'

/**
 * JStyle V8 (bracelet, no display) protocol, adapted from the 2025 driver (JStyle2025.js) using the V8 Android SDK 8.0 and V8.xlsx.
 * The V8 uses the same frames, CRC, GATT service and, for the commands implemented here, the same layouts as the 2025,
 * except the temperature history (0x62 instead of 0x65).
 * Live ECG (0x28 type 4 + 0x07) follows the SDK demo, tested on hardware.
 * Live PPG (blood glucose test, 0x78 + 0x3A, 50 Hz) follows V8.xlsx and the SDK demo, tested on hardware.
 * On-demand HR / SpO2 measurement (0x28 types 2-3 with duration + real-time mode 0x09) follows V8.xlsx and the SDK demo, tested on hardware; HRV (type 1) is not supported.
 */
export class JStyleV8 extends BLEDevice {

    static #DATA_Service_UUID = '0000fff0-0000-1000-8000-00805f9b34fb'
    static #TX_Characteristic_UUID = '0000fff6-0000-1000-8000-00805f9b34fb'
    static #RX_Characteristic_UUID = '0000fff7-0000-1000-8000-00805f9b34fb'

    #replyCallbacks = {}
    // persistent callbacks for streamed data, keyed by command byte (not removed after one packet)
    #streamCallbacks = {}


    /**
     * Finds a device given a name prefix
     * @param {string} namePrefix - prefix of a name
     * @returns {Promise<JStyleV8>} one JStyleV8 instance
     */
    static async findjStyleByName (namePrefix) {
        let dev = await navigator.bluetooth.requestDevice({
            filters: [
                { namePrefix },
                { services: [JStyleV8.#DATA_Service_UUID] }
            ]
        })

        return new JStyleV8(dev)
    }

    /**
     * Creates a new jStyle instance
     * @param {Object} device - BLE device
     */
    constructor(device) {
        super(device)
    }


    /**
     * Connects to the jStyle
     * @param {Function} disconnectCallback - called when the device disconnects
     * @returns {PromiseLike} 
     */
    async connect (disconnectCallback) {
        await super.connect(disconnectCallback)

        return this.startNotifications(JStyleV8.#DATA_Service_UUID, JStyleV8.#RX_Characteristic_UUID, (event) => {
            const value = event.target.value
            // In Chrome 50+, a DataView is returned instead of an ArrayBuffer.
            const btvalues = value.buffer ? value : new DataView(value)
            if (btvalues.byteLength > 0) {
                let cmd = btvalues.getUint8(0)

                if (this.#replyCallbacks[cmd]) {
                    this.#replyCallbacks[cmd](btvalues)
                } else if (this.#streamCallbacks[cmd]) {
                    this.#streamCallbacks[cmd](btvalues)
                } else {
                    console.error('No callback for command ' + cmd)
                }

            } else {
                console.error('Response with no data?')
            }
        })
    }

    /**
     * Sends a command to the watch, adds a final CRC too
     * @param {number} command - command to be sent, as a number (should fit within 1 byte)
     * @param {DataView} data - any associated data, as DataView, should be no longer than 14 bytes
     * @returns {PromiseLike} 
     */
    async #sendCommand (command, data) {
        console.log('-> Sending command ' + command)
        let outData = new Uint8Array(16)
        // copy command
        outData[0] = command & 0xff

        let crc = 0
        for (let i = 0; i < outData.length - 1; i++) {
            // copy the data
            if ((data != null) && (i > 0) && (i <= data.byteLength)) {
                outData[i] = data.getUint8(i - 1)
            }
            crc += outData[i]
        }
        // add CRC
        outData[outData.length - 1] = crc & 0xff

        return super.writeCharacteristic(JStyleV8.#DATA_Service_UUID, JStyleV8.#TX_Characteristic_UUID, outData)
    }

    #fromNumAsHexToNumAsDec (num) {
        return parseInt(num.toString(16))
    }

    #fromNumAsDecToNumAsHex (num) {
        return parseInt('' + num, 16)
    }


    /**
     * Waits for a reply to a given command
     * @param {number} command - command to wait for, as a number (should fit within 1 byte)
     * @returns {Promise<DataView>} 
     */
    async #waitForReply (command) {
        return new Promise((resolve, reject) => {
            let timeoutId = setTimeout(() => {
                // time out no reply !
                delete this.#replyCallbacks[command]
                console.error('timeout!')
                reject()
            }, 1000)
            this.#replyCallbacks[command] = (btvalues) => {
                // got a reply before timeout
                clearTimeout(timeoutId)
                delete this.#replyCallbacks[command]
                resolve(btvalues)
            }
        })

    }

    /**
     * Gets the device version as string
     * @returns {Promise<string>}
     */
    async getDeviceVersion () {
        let replyPromise = this.#waitForReply(CMDS.getDeviceVersion).then((btvalues) => {
            console.log('Got device version reply ', btvalues)
            let ver = btvalues.getUint8(1) + '.' + btvalues.getUint8(2) + '.' + btvalues.getUint8(3) + '.' + btvalues.getUint8(4)
            return ver
        })
        // first we send the command, then we wait
        await this.#sendCommand(CMDS.getDeviceVersion)
        return replyPromise
    }

    /**
     * @typedef {Object} BatteryStatus - battery information
     * @property {number} level - battery level in %
     * @property {number} charging - 1 if charging, 0 if not
     * @property {number} voltage - battery voltage in mV
     * (the 2025 reply has no charging state or voltage, unlike the V8)
     */

    /**
     * Gets the device battery level, charging state and voltage
     * @returns {Promise<BatteryStatus>}
     */
    async getBatteryLevel () {
        let replyPromise = this.#waitForReply(CMDS.getBatteryLevel).then((btvalues) => {
            console.log('Got device battery reply ', btvalues)
            /** @type {BatteryStatus} */
            let battery = {
                level: btvalues.getUint8(1),
                chargingState: btvalues.getUint8(2),
                voltage: btvalues.getUint16(3, true)
            }
            return battery
        })
        // first we send the command, then we wait
        await this.#sendCommand(CMDS.getBatteryLevel)
        return replyPromise
    }

    /**
     * Gets the device name
     * @returns {Promise<string>} - device name
     */
    async getName () {
        let replyPromise = this.#waitForReply(CMDS.getName).then((btvalues) => {
            console.log('Got device name reply ', btvalues)
            const decoder = new TextDecoder('utf8')
            const nameDV = new DataView(btvalues.buffer, 1, 15)
            const name = decoder.decode(nameDV).replace(/\0/g, '') // remove null characters
            return name
        })
        // first we send the command, then we wait
        await this.#sendCommand(CMDS.getName)
        return replyPromise
    }

    /**
     * Gets the device MAC address
     * @returns {Promise<string>} - Bluetooth MAC address in format XX:XX:XX:XX:XX:XX
     */
    async getMACAddress () {
        let replyPromise = this.#waitForReply(CMDS.getMACAddress).then((btvalues) => {
            console.log('Got device MAC address reply ', btvalues)
            let macAddress = ''
            for (let i = 1; i < 7; i++) {
                macAddress += ('0' + btvalues.getUint8(i).toString(16)).slice(-2).toUpperCase()
                if (i < 6) {
                    macAddress += ':'
                }
            }
            return macAddress
        })
        await this.#sendCommand(CMDS.getMACAddress)
        return replyPromise
    }



    /**
     * @typedef {Object} DeviceTime - time set on the watch
     * @property {number} year - year
     * @property {number} month - month (1-12)
     * @property {number} day - day of the month
     * @property {number} hour - hour (0-23)
     * @property {number} minutes - minutes (0-59)
     * @property {number} seconds - seconds (0-59)
     * @property {string} gpsDate - date according to GPS
     */

    /**
     * Gets the device time
     * @returns {Promise<DeviceTime>}
     */
    async getTime () {
        let replyPromise = this.#waitForReply(CMDS.getTime).then((btvalues) => {
            console.log('Got device time reply ', btvalues)
            /** @type {DeviceTime} */
            let deviceTime = {
                year: 2000 + this.#fromNumAsHexToNumAsDec(btvalues.getUint8(1)),
                month: this.#fromNumAsHexToNumAsDec(btvalues.getUint8(2)),
                day: this.#fromNumAsHexToNumAsDec(btvalues.getUint8(3)),
                hour: this.#fromNumAsHexToNumAsDec(btvalues.getUint8(4)),
                minutes: this.#fromNumAsHexToNumAsDec(btvalues.getUint8(5)),
                seconds: this.#fromNumAsHexToNumAsDec(btvalues.getUint8(6)),
                gpsDate: this.#fromNumAsHexToNumAsDec(btvalues.getUint8(9)) + '.' + this.#fromNumAsHexToNumAsDec(btvalues.getUint8(10)) + '.' + this.#fromNumAsHexToNumAsDec(btvalues.getUint8(11))
            }
            return deviceTime
        })
        // first we send the command, then we wait
        await this.#sendCommand(CMDS.getTime)
        return replyPromise
    }

    /**
     * Sets the clock date and time
     * @param {Date} dateTime - current date and time as JS date
     * @returns {Promise<void>}
     */
    async setTime (dateTime) {

        // message, contains 8 bytes
        const buffer = new ArrayBuffer(8)
        // same buffer, as dataview
        let dateTimeConfig = new DataView(buffer)

        let yearPost2k = dateTime.getFullYear() - 2000
        dateTimeConfig.setUint8(0, this.#fromNumAsDecToNumAsHex(yearPost2k))

        let monthFrom1 = dateTime.getMonth() + 1
        dateTimeConfig.setUint8(1, this.#fromNumAsDecToNumAsHex(monthFrom1))

        let day = dateTime.getDate()
        dateTimeConfig.setUint8(2, this.#fromNumAsDecToNumAsHex(day))

        let hour = dateTime.getHours()
        dateTimeConfig.setUint8(3, this.#fromNumAsDecToNumAsHex(hour))

        let minutes = dateTime.getMinutes()
        dateTimeConfig.setUint8(4, this.#fromNumAsDecToNumAsHex(minutes))

        let secs = dateTime.getSeconds()
        dateTimeConfig.setUint8(5, this.#fromNumAsDecToNumAsHex(secs))

        // time zone offset in hours
        let offset = 0
        let TZOffsetH = Math.round((- dateTime.getTimezoneOffset()) / 60)
        if (TZOffsetH < 0) {
            // offset is stored as ABS
            offset = -TZOffsetH
        } else {
            // offset is offsetted!
            offset = TZOffsetH + 0x80
        }

        dateTimeConfig.setUint8(7, offset)

        let replyPromise = this.#waitForReply(CMDS.setTime).then((btvalues) => {
            console.log('Got device time set OK ', btvalues)
            return
        })
        // first we send the command, then we wait
        await this.#sendCommand(CMDS.setTime, dateTimeConfig)
        return replyPromise
    }

    /**
     * @typedef {Object} UserProfile - user profile info
     * @property {number} gender - 1 for male, 0 for female (as in the Android SDK MyPersonalInfo)
     * @property {number} age - in years
     * @property {number} height - in cm
     * @property {number} weight - in kg
     * @property {number} strideLength - in cm
     * @property {string} userDeviceId - ?
     */

    /**
     * Gets the user profile infor
     * @returns {Promise<UserProfile>}
     */
    async getUserProfile () {
        let replyPromise = this.#waitForReply(CMDS.getUserProfile).then((btvalues) => {
            console.log('Got user profile', btvalues)
            const decoder = new TextDecoder()
            const userDeviceIdDV = new DataView(btvalues.buffer, 6, 5)
            const userDeviceId = decoder.decode(userDeviceIdDV)
            /** @type {UserProfile} */
            let userProfile = {
                gender: btvalues.getUint8(1),
                age: btvalues.getUint8(2),
                height: btvalues.getUint8(3),
                weight: btvalues.getUint8(4),
                strideLength: btvalues.getUint8(5),
                userDeviceId: userDeviceId,
            }
            return userProfile
        })
        // first we send the command, then we wait
        await this.#sendCommand(CMDS.getUserProfile)
        return replyPromise
    }

    /**
    * Sets the user profile
    * @param {UserProfile} profile - user profile
    */
    async setUserProfile (profile) {

        const buffer = new ArrayBuffer(5)
        // same buffer, as dataview
        let userProfileDV = new DataView(buffer)

        userProfileDV.setUint8(0, profile.gender)
        userProfileDV.setUint8(1, profile.age)
        userProfileDV.setUint8(2, profile.height)
        userProfileDV.setUint8(3, profile.weight)
        userProfileDV.setUint8(4, profile.strideLength)

        let replyPromise = this.#waitForReply(CMDS.setUserProfile).then((btvalues) => {
            console.log('Got user profile set OK ', btvalues)
            return
        })
        // first we send the command, then we wait
        await this.#sendCommand(CMDS.setUserProfile, userProfileDV)
        return replyPromise
    }

    /**
     * @typedef {Object} AutoModeWeekDays - days on which automatic data collection is active (1 = active, 0 = not active)
     * @property {number} monday
     * @property {number} tuesday
     * @property {number} wednesday
     * @property {number} thursday
     * @property {number} friday
     * @property {number} saturday
     * @property {number} sunday
     */

    /**
     * Sets automatic data collection mode
     * @param {number} startHour - hour to start automatic data collection (0-23)
     * @param {number} startMinute - minute to start automatic data collection (0-59)
     * @param {number} stopHour - hour to stop automatic data collection (0-23)
     * @param {number} stopMinute - minute to stop automatic data collection (0-59)
     * @param {number} intervalMinutes - interval in minutes for automatic data collection, default is 15 minutes (only checked when mode is 2)
     * @param {number} type - type of automatic data collection, 1=AutoHeartRate, 2=AutoSpo2, 3=AutoTemp, 4=AutoHrv
     * @param {number} mode - 0 = off, 1 = measure continuously between start and stop time, 2 = measure every intervalMinutes between start and stop time (default)
     * @param {AutoModeWeekDays} [weekDays] - days on which the collection is active, same format returned by getAutoMode; if omitted all days are active
     * @returns {Promise<void>} - resolves when the command is sent and reply is received
     */
    async setAutoMode (startHour, startMinute, stopHour, stopMinute, intervalMinutes = 15, type = 1, mode = 2, weekDays = undefined) {

        if (![0, 1, 2].includes(mode)) {
            throw new Error('Mode must be 0 (off), 1 (continuous) or 2 (interval)')
        }
        if (mode === 2 && (intervalMinutes < 1 || intervalMinutes > 60)) {
            throw new Error('Interval minutes must be between 1 and 60')
        }
        if (type < 1 || type > 4) {
            throw new Error('Type must be between 1 and 4')
        }
        // bit 0 = Monday ... bit 6 = Sunday, as parsed by getAutoMode
        let weekMask = 255 // all days
        if (weekDays) {
            const dayNames = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']
            weekMask = 0
            dayNames.forEach((name, bit) => {
                if (weekDays[name]) weekMask |= (1 << bit)
            })
        }
        const buffer = new ArrayBuffer(9)
        const automodeDV = new DataView(buffer)


        automodeDV.setUint8(0, mode) // 0 = off, 1 = continuous, 2 = interval
        automodeDV.setUint8(1, this.#fromNumAsDecToNumAsHex(startHour))
        automodeDV.setUint8(2, this.#fromNumAsDecToNumAsHex(startMinute))
        automodeDV.setUint8(3, this.#fromNumAsDecToNumAsHex(stopHour))
        automodeDV.setUint8(4, this.#fromNumAsDecToNumAsHex(stopMinute))
        automodeDV.setUint8(5, weekMask) // week days, 255 means all days
        automodeDV.setUint16(6, intervalMinutes, true) // time in minutes, little endian
        automodeDV.setUint8(8, type) // type: 1=AutoHeartRate, 2=AutoSpo2, 3=AutoTemp, 4=AutoHrv

        let replyPromise = this.#waitForReply(CMDS.setAutoMode).then((btvalues) => {
            console.log('Got automode set OK ', btvalues)
            return
        })
        await this.#sendCommand(CMDS.setAutoMode, automodeDV)
        return replyPromise
    }

    /**
     * Gets the automatic data collection mode
     * @param {mode} type - type of automatic data collection, 1=AutoHeartRate, 2=AutoSpo2, 3=AutoTemp, 4=AutoHrv
     * @returns {Promise<void>} - resolves when the command is sent and reply is received
     */
    async getAutoMode (type) {
        if (type < 1 || type > 4) {
            throw new Error('Type must be between 1 and 4')
        }
        let replyPromise = this.#waitForReply(CMDS.getAutoMode).then((btvalues) => {
            if (btvalues.getUint8(0) === CMDS.getAutoMode) {
                console.log('Got automode reply ', btvalues)
                let enabled = btvalues.getUint8(1) // mode: 0 = off, 1 = continuous, 2 = interval
                let startHour = this.#fromNumAsHexToNumAsDec(btvalues.getUint8(2)) // start hour
                let startMinutes = this.#fromNumAsHexToNumAsDec(btvalues.getUint8(3)) // start minutes
                let stopHour = this.#fromNumAsHexToNumAsDec(btvalues.getUint8(4)) // stop hour
                let stopMinutes = this.#fromNumAsHexToNumAsDec(btvalues.getUint8(5)) // stop minutes
                // Reverse order of the bits (LSB first) and only includes 7 bits
                // 00000101 gives 1-0-1-0-0-0-0
                // last bit is Monday, second last bit is Tuesday, etc.
                // supposing that Monday is the first day of the week !
                let weekDays = {
                    monday: btvalues.getUint8(6) & 0x01,
                    tuesday: btvalues.getUint8(6) >> 1 & 0x01,
                    wednesday: btvalues.getUint8(6) >> 2 & 0x01,
                    thursday: btvalues.getUint8(6) >> 3 & 0x01,
                    friday: btvalues.getUint8(6) >> 4 & 0x01,
                    saturday: btvalues.getUint8(6) >> 5 & 0x01,
                    sunday: btvalues.getUint8(6) >> 6 & 0x01
                }
                let intervalMinutes = btvalues.getUint16(7, true) // interval in minutes

                return { enabled, startHour, startMinutes, stopHour, stopMinutes, weekDays, intervalMinutes }
            } else {
                throw new Error('Unexpected command ' + btvalues.getUint8(0) + ' received when querying automatic mode')
            }
        })

        const buffer = new ArrayBuffer(1)
        const automodeDV = new DataView(buffer)
        automodeDV.setUint8(0, type) // type: 1=AutoHeartRate, 2=AutoSpo2, 3=AutoTemp, 4=AutoHrv
        await this.#sendCommand(CMDS.getAutoMode, automodeDV)
        return replyPromise
    }


    /**
    * Clears data from watch
    */
    async clearData () {
        let replyPromise = this.#waitForReply(CMDS.clearData).then((btvalues) => {
            console.log('Got clear data OK ', btvalues)
            return
        })
        await this.#sendCommand(CMDS.clearData)
        return replyPromise
    }

    /**
     * @typedef {Object} DailyActivitySummary - summary of daily activity
     * @property {number} recordCount - count of the record
     * @property {number} year - year
     * @property {number} month - month (1-12)
     * @property {number} day - day of the month
     * @property {number} steps - number of steps
     * @property {number} exerciseMinutes - exercise time in minutes
     * @property {number} distance - distance in meters
     * @property {number} calories - calories burned
     * @property {number} goal - goal in steps
     * @property {number} activeMinutes - active minutes
     */

    /**
    * Queries activity summary data, one summary record per day
    * @param {Date} fromDate - date from which to start querying, if not provided, queries all data
    * @returns {Promise<Array<DailyActivitySummary>>} - array of activity records, each record is an object with year, month, day, steps, time, distance and calories
    */
    async getDailyActivitySummaryHistory (fromDate) {
        /**
         * @type {Array<DailyActivitySummary>}
         */
        let activityHistory = []

        let historyConfigDV = new DataView(new ArrayBuffer(6))
        historyConfigDV.setUint8(0, 0) // mode: 0=start, 2=continue, 0x99=delete

        if (fromDate) {
            let yearPost2k = fromDate.getFullYear() - 2000
            historyConfigDV.setUint8(3, this.#fromNumAsDecToNumAsHex(yearPost2k))

            let monthFrom1 = fromDate.getMonth() + 1
            historyConfigDV.setUint8(4, this.#fromNumAsDecToNumAsHex(monthFrom1))

            let day = fromDate.getDate()
            historyConfigDV.setUint8(5, this.#fromNumAsDecToNumAsHex(day))
        }

        let recordsBurstSent = 0

        let getOneRecord = async (btvalues) => {
            console.log('Got activity history data')
            recordsBurstSent++
            let shouldFinish = false

            // records take either 26 or 27 bytes
            // additionally, an "end record" (record with just the end flag) takes only 2 bytes
            let recordSize = 27
            const packetLen = btvalues.byteLength
            if (packetLen >= 26) {
                if (packetLen % 26 == 0) {
                    recordSize = 26
                } else if (packetLen % 27 == 0) {
                    recordSize = 27
                } else {
                    // cases where the packet size is not mulitple of 27 or 26 bytes
                    // the packet may contain an extra "end record"
                    if ((packetLen - 2) % 26 == 0) {
                        recordSize = 26
                    } else if ((packetLen - 2) % 27 == 0) {
                        recordSize = 27
                    } else {
                        console.warn('Packet size is ' + packetLen + ', strange! Let\'s finish it here')
                        // packet size is strange, let's finish acquisition
                        shouldFinish = true
                    }
                }
                // get the number of records in this packet
                const nRecords = Math.floor(packetLen / recordSize)
                console.log('records in this packet: ' + nRecords, 'record size: ' + recordSize)
                if (nRecords == 0) {
                    console.warn('No records in this packet, but we got some data, maybe the packet is not well formed?')
                    // no more data is expected to arrive
                    shouldFinish = true
                } else {
                    for (let i = 0; i < nRecords; i++) {
                        // structure of an activity record:
                        // byte 0 = command
                        // byte 1 = record counter if 0xff = no more records (end record)
                        // byte 2 = year (minus 2000)
                        // byte 3 = month
                        // byte 4 = day of month
                        // bytes 5-8 = step count
                        // bytes 9-12 = exercise minutes
                        // bytes 13-16 = distance (x 100)
                        // bytes 17-20 = calories (x 100)
                        // bytes 21-(22) = goal (only byte 21 if count is 26, else bytes 21-22)
                        // bytes 22-26 (23-26) = active minutes

                        if (btvalues.getUint8(i * recordSize) == CMDS.getDailyActivitySummaryHistory) {
                            let recordCount = btvalues.getUint8(1 + i * recordSize)

                            let flag = 1 + (i + 1) * recordSize;
                            if (flag < packetLen && btvalues.getUint8(flag) === 0xff) {
                                console.log('Got end record, will finish acquisition')
                                // no more data
                                shouldFinish = true
                            }

                            let goal = 0
                            if (recordSize == 26) {
                                goal = btvalues.getUint8(21 + i * recordSize, true)

                            } else {
                                goal = btvalues.getUint8(21 + i * recordSize) + (btvalues.getUint8(22 + i * recordSize) << 8)
                            }
                            /**
                             * @type {DailyActivitySummary}
                             */
                            let activityRecord = {
                                recordCount: recordCount,
                                year: 2000 + this.#fromNumAsHexToNumAsDec(btvalues.getUint8(2 + i * recordSize)),
                                month: this.#fromNumAsHexToNumAsDec(btvalues.getUint8(3 + i * recordSize)),
                                day: this.#fromNumAsHexToNumAsDec(btvalues.getUint8(4 + i * recordSize)),
                                steps: btvalues.getUint32(5 + i * recordSize, true), // 32 bits u integer, little endian
                                exerciseMinutes: btvalues.getUint32(9 + i * recordSize, true),
                                distance: btvalues.getUint32(13 + i * recordSize, true) / 100,
                                calories: btvalues.getUint32(17 + i * recordSize, true) / 100,
                                goal: goal,
                                activeMinutes: btvalues.getUint32((recordSize - 4) + i * recordSize, true) // this may be exercise time, not sure
                            }
                            console.log('activity sample ' + activityRecord.year + '-' + activityRecord.month + '-' + activityRecord.day, activityRecord)
                            activityHistory.push(activityRecord)
                        } else {
                            console.error('Got unexpected command ' + btvalues.getUint8(i * recordSize) + ' in activity history')
                            // shouldn't happen, maybe the recordsize is not well estimated?
                        }

                    }
                    // if there is any record left
                    console.log('Bytes left after records: ' + (packetLen - nRecords * recordSize))
                    if (packetLen >= (nRecords * recordSize) + 2) {
                        // maybe there's the end record?
                        if (btvalues.getUint8(nRecords * recordSize) == CMDS.getDailyActivitySummaryHistory) {
                            console.log('first byte is activity history command, checking for end record')
                            if (btvalues.getUint8((nRecords * recordSize) + 1) == 0xff) {
                                console.log('Second byte is end record, no more activity records')
                                shouldFinish = true
                            }
                        }
                    }
                }
            } else {
                console.log('Packet length is too short, got ' + packetLen + ', likely an end record?')
                // not enough data just signal that it's finished
                shouldFinish = true
            }

            if (shouldFinish) {
                console.log('No more activity records, return data')
                // no need to get more records, return the ones we have so far
                return activityHistory
            } else {
                console.log('More activity records, getting next one')
                // get next record, repeat
                // wait for the next packet to arrive:
                let replyPromise = this.#waitForReply(CMDS.getDailyActivitySummaryHistory).then(getOneRecord)

                if (recordsBurstSent >= 50) {
                    recordsBurstSent = 0
                    // send a continue message
                    historyConfigDV.setUint8(0, 2) // mode: 0=start, 2=continue, 0x99=delete
                    this.#sendCommand(CMDS.getDailyActivitySummaryHistory, historyConfigDV)
                }

                return replyPromise
            }
        }
        let replyPromise = this.#waitForReply(CMDS.getDailyActivitySummaryHistory).then(getOneRecord)

        await this.#sendCommand(CMDS.getDailyActivitySummaryHistory, historyConfigDV)
        return replyPromise
    }

    /**
     * Deletes daily activity summary history from the watch
     * @param {Date} fromDate - date from which to start deleting, if not provided, deletes all data
     * @returns {Promise<void>} - resolves when the command is sent and reply is received
     */
    async deleteDailyActivitySummaryHistory (fromDate) {
        let replyPromise = this.#waitForReply(CMDS.getDailyActivitySummaryHistory).then((btvalues) => {
            console.log('Daily activity summary history deleted', btvalues)
            return
        })

        let historyConfigDV = new DataView(new ArrayBuffer(6))
        historyConfigDV.setUint8(0, 0x99) // mode: 0=start, 2=continue, 0x99=delete

        if (fromDate) {
            let yearPost2k = fromDate.getFullYear() - 2000
            historyConfigDV.setUint8(3, this.#fromNumAsDecToNumAsHex(yearPost2k))

            let monthFrom1 = fromDate.getMonth() + 1
            historyConfigDV.setUint8(4, this.#fromNumAsDecToNumAsHex(monthFrom1))

            let day = fromDate.getDate()
            historyConfigDV.setUint8(5, this.#fromNumAsDecToNumAsHex(day))
        }

        await this.#sendCommand(CMDS.getDailyActivitySummaryHistory, historyConfigDV)
        return replyPromise
    }


    /**
     * @typedef {Object} Sleep - sleep record
     * @property {number} recordCount - count of the record
     * @property {number} year - year
     * @property {number} month - month (1-12)
     * @property {number} day - day of the month
     * @property {number} hour - hour (0-23)
     * @property {number} minutes - minutes (0-59)
     * @property {number} seconds - seconds (0-59)
     * @property {number} sleepStageDurationMins - minutes covered by each element of sleepStages (1 or 5)
     * @property {Array<number>} sleepStages - sleep stage for each period of sleepStageDurationMins minutes:
     *   1 = deep sleep, 2 = light sleep, 3 = REM, any other value (e.g. 0, 5) = awake (V8.xlsx; the 2025 docs do not define the codes)
     */

    /**
    * Queries sleep data
    * @param {Date} fromDate - date from which to start querying, if not provided, queries all data
    * @returns {Promise<Array<Sleep>>} - array of activity records
    */
    async getSleepHistory (fromDate) {

        let sleepHistory = []

        let historyConfigDV = new DataView(new ArrayBuffer(9))
        historyConfigDV.setUint8(0, 0) // mode: 0=start, 2=continue, 0x99=delete

        if (fromDate) {
            let yearPost2k = fromDate.getFullYear() - 2000
            historyConfigDV.setUint8(3, this.#fromNumAsDecToNumAsHex(yearPost2k))

            let monthFrom1 = fromDate.getMonth() + 1
            historyConfigDV.setUint8(4, this.#fromNumAsDecToNumAsHex(monthFrom1))

            let day = fromDate.getDate()
            historyConfigDV.setUint8(5, this.#fromNumAsDecToNumAsHex(day))

            let hour = fromDate.getHours()
            historyConfigDV.setUint8(6, this.#fromNumAsDecToNumAsHex(hour))

            let minutes = fromDate.getMinutes()
            historyConfigDV.setUint8(7, this.#fromNumAsDecToNumAsHex(minutes))

            let seconds = fromDate.getSeconds()
            historyConfigDV.setUint8(8, this.#fromNumAsDecToNumAsHex(seconds))
        }

        let packetsSent = 0

        /**
         * Decode Binary - Coded Decimal (BCD) value  
         * this function takes a byte where each nibble (4 bits) represents a decimal digit (0-9) and converts it 
         * into a two-character string representing those two digits  
         * @param {number} byte 
         * @returns {number} - the decoded decimal value
         */
        const decodeBCD = (byte) => {
            let firstDigit = (byte & 0xf0) >>> 4
            let secondDigit = byte & 0x0f
            return firstDigit * 10 + secondDigit
        }

        let getOneRecord = async (btvalues) => {
            console.log('Got activity history data')
            packetsSent++
            let shouldFinish = (btvalues.getUint8(btvalues.byteLength - 1) == 0xff) && (btvalues.getUint8(btvalues.byteLength - 2) == CMDS.getSleeepHistory)

            if (btvalues.byteLength === 130 || (shouldFinish && btvalues.byteLength === 132)) {
                // One minute sleep data

                if (btvalues.getUint8(0) == CMDS.getSleeepHistory) {
                    let sleepLength = btvalues.getUint8(9)
                    let sleepMinutes = []
                    for (let i = 0; i < sleepLength; i++) {
                        sleepMinutes.push(btvalues.getUint8(10 + i))
                    }

                    let sleepRecord = {
                        year: 2000 + decodeBCD(btvalues.getUint8(3)),
                        month: decodeBCD(btvalues.getUint8(4)),
                        day: decodeBCD(btvalues.getUint8(5)),
                        hour: decodeBCD(btvalues.getUint8(6)),
                        minutes: decodeBCD(btvalues.getUint8(7)),
                        seconds: decodeBCD(btvalues.getUint8(8)),
                        sleepStageDurationMins: 1,
                        sleepStages: sleepMinutes
                    }

                    sleepHistory.push(sleepRecord)
                    console.log('Sleep record: ', sleepRecord)
                } else {
                    console.error('Got unexpected command ' + btvalues.getUint8(0) + ' in sleep history')
                    // maybe finish?
                }
            } else {
                const recordSize = 34
                const packetLen = btvalues.byteLength

                if (packetLen >= 34) {
                    // get the number of records in this packet
                    const nRecords = Math.floor(packetLen / recordSize)
                    console.log('records in this packet: ' + nRecords, 'record size: ' + recordSize)
                    if (nRecords == 0) {
                        console.warn('No records in this packet, but we got some data, maybe the packet is not well formed?')
                        // no more data is expected to arrive
                        shouldFinish = true
                    } else {
                        for (let i = 0; i < nRecords; i++) {
                            // structure of an activity record:
                            // byte 0 =  command
                            // byte 1 = 
                            // byte 2 = 
                            // byte 3 = year (minus 2000)
                            // byte 4 = month
                            // byte 5 = day of month
                            // byte 6 = hour
                            // byte 7 = minutes
                            // byte 8 = seconds
                            // byte 9 = sleep length in 5 minutes
                            // bytes 10-34 = sleep details, each byte is a 5 minute period

                            let sleepLength = btvalues.getUint8(9 + i * recordSize)
                            let sleep5Minutes = []
                            for (let j = 0; j < sleepLength; j++) {
                                sleep5Minutes.push(btvalues.getUint8(10 + j + i * recordSize))
                            }


                            let sleepRecord = {
                                year: 2000 + decodeBCD(btvalues.getUint8(3 + i * recordSize)),
                                month: decodeBCD(btvalues.getUint8(4 + i * recordSize)),
                                day: decodeBCD(btvalues.getUint8(5 + i * recordSize)),
                                hour: decodeBCD(btvalues.getUint8(6 + i * recordSize)),
                                minutes: decodeBCD(btvalues.getUint8(7 + i * recordSize)),
                                seconds: decodeBCD(btvalues.getUint8(8 + i * recordSize)),
                                sleepStageDurationMins: 5,
                                sleepStages: sleep5Minutes
                            }

                            sleepHistory.push(sleepRecord)
                            console.log('Sleep record: ', sleepRecord)

                        }
                    }
                } else {
                    console.log('Packet length is too short, got ' + packetLen + ', likely an end record?')
                    // not enough data just signal that it's finished
                    shouldFinish = true
                }

            }

            if (shouldFinish) {
                console.log('No more sleep records, return data')
                // no need to get more records, return the ones we have so far
                return sleepHistory
            } else {
                console.log('More sleep records, getting next one')
                // get next record, repeat
                // wait for the next packet to arrive:
                let replyPromise = this.#waitForReply(CMDS.getSleeepHistory).then(getOneRecord)

                if (packetsSent >= 50) {
                    packetsSent = 0
                    // send a continue message
                    historyConfigDV.setUint8(0, 2) // mode: 0=start, 2=continue, 0x99=delete
                    this.#sendCommand(CMDS.getSleeepHistory, historyConfigDV)
                }

                return replyPromise
            }
        }
        let replyPromise = this.#waitForReply(CMDS.getSleeepHistory).then(getOneRecord)

        await this.#sendCommand(CMDS.getSleeepHistory, historyConfigDV)
        return replyPromise
    }

    /**
     * Deletes sleep history from the watch
     * @param {Date} fromDate - date from which to start deleting, if not provided, deletes all data
     * @returns {Promise<void>} - resolves when the command is sent and reply is received
     */
    async deleteSleepHistory (fromDate) {
        let replyPromise = this.#waitForReply(CMDS.getSleeepHistory).then((btvalues) => {
            console.log('Sleep history deleted', btvalues)
            return
        })

        let historyConfigDV = new DataView(new ArrayBuffer(9))
        historyConfigDV.setUint8(0, 0x99) // mode: 0=start, 2=continue, 0x99=delete

        if (fromDate) {
            let yearPost2k = fromDate.getFullYear() - 2000
            historyConfigDV.setUint8(3, this.#fromNumAsDecToNumAsHex(yearPost2k))

            let monthFrom1 = fromDate.getMonth() + 1
            historyConfigDV.setUint8(4, this.#fromNumAsDecToNumAsHex(monthFrom1))

            let day = fromDate.getDate()
            historyConfigDV.setUint8(5, this.#fromNumAsDecToNumAsHex(day))

            let hour = fromDate.getHours()
            historyConfigDV.setUint8(6, this.#fromNumAsDecToNumAsHex(hour))

            let minutes = fromDate.getMinutes()
            historyConfigDV.setUint8(7, this.#fromNumAsDecToNumAsHex(minutes))

            let seconds = fromDate.getSeconds()
            historyConfigDV.setUint8(8, this.#fromNumAsDecToNumAsHex(seconds))
        }

        await this.#sendCommand(CMDS.getSleeepHistory, historyConfigDV)
        return replyPromise
    }

    /**
     * As all hisotory commands are similar, this function is used to get history data
     * @param {number} command - command to get history for, as a number (should fit within 1 byte)
     * @param {Date} fromDate - date from which to start querying, if not provided, queries all data
     * @param {number} recordSize - size of the record in bytes, or 0 when each packet is one record of variable length (e.g. PPI)
     * @param {Function} parseOneRecord - function to parse one record, should take a DataView as argument and return an object with the parsed data
     * @returns {Promise<Array>} - array of records, each record is an object with the parsed data
     */
    async #getHistory (command, fromDate, recordSize, parseOneRecord) {
        let history = []

        let historyConfigDV = new DataView(new ArrayBuffer(9))
        /**
         * mode:
         * 99: Delete step details,
         * 0: Read the most recent step details.
         * 2: Continue reading the next segment of data at the position last read
         */
        const mode = 0
        historyConfigDV.setUint8(0, mode)

        if (fromDate) {
            let yearPost2k = fromDate.getFullYear() - 2000
            historyConfigDV.setUint8(3, this.#fromNumAsDecToNumAsHex(yearPost2k))

            let monthFrom1 = fromDate.getMonth() + 1
            historyConfigDV.setUint8(4, this.#fromNumAsDecToNumAsHex(monthFrom1))

            let day = fromDate.getDate()
            historyConfigDV.setUint8(5, this.#fromNumAsDecToNumAsHex(day))

            let hour = fromDate.getHours()
            historyConfigDV.setUint8(6, this.#fromNumAsDecToNumAsHex(hour))

            let minutes = fromDate.getMinutes()
            historyConfigDV.setUint8(7, this.#fromNumAsDecToNumAsHex(minutes))

            let seconds = fromDate.getSeconds()
            historyConfigDV.setUint8(8, this.#fromNumAsDecToNumAsHex(seconds))
        }

        let recordsBurstSent = 0

        let getOneRecord = async (btvalues) => {
            console.log('Got history data', btvalues)
            recordsBurstSent++
            let shouldFinish = false

            const packetLen = btvalues.byteLength
            if (packetLen && (btvalues.getUint8(0) == command)) {
                if (btvalues.getUint8(packetLen - 1) == 0xff) {
                    // end of data is signalled by 0xff byte
                    shouldFinish = true
                }
                if (!recordSize && shouldFinish) {
                    // variable-length records: the end packet carries no record
                    console.log('End packet: ' + packetLen + ' bytes')
                } else if (packetLen >= recordSize) {
                    // get the number of records in this packet
                    const size = recordSize || packetLen
                    const nRecords = Math.floor(packetLen / size)
                    console.log('records in this packet: ' + nRecords)
                    if (nRecords == 0) {
                        console.warn('No records in this packet, finish acquisition')
                        // no more data is expected to arrive
                        shouldFinish = true
                    } else {
                        for (let i = 0; i < nRecords; i++) {

                            if (btvalues.getUint8(i * size) == command) {

                                let recordDV = new DataView(btvalues.buffer, btvalues.byteOffset + i * size, size);
                                let parsedRecord = parseOneRecord(recordDV)

                                history.push(parsedRecord)
                            } else {
                                console.error('Got unexpected command ' + btvalues.getUint8(i * size) + ' when querying for command ' + command)
                                // shouldn't happen, maybe the recordsize is not well estimated?
                                shouldFinish = true
                            }
                        }
                    }
                } else {
                    console.log('Packet length is too short, got ' + packetLen + ', likely an end record?')
                    // not enough data just signal that it's finished
                    shouldFinish = true
                }
            } else {
                console.error('Got unexpected command ' + btvalues.getUint8(0) + ' when querying for command ' + command)
                shouldFinish = true
            }

            if (shouldFinish) {
                console.log('No more records, return data')
                // no need to get more records, return the ones we have so far
                return history
            } else {
                console.log('More records, getting next one')
                // get next record, repeat
                // wait for the next packet to arrive:
                let replyPromise = this.#waitForReply(command).then(getOneRecord)

                if (recordsBurstSent >= 50) {
                    recordsBurstSent = 0
                    // send a continue message
                    historyConfigDV.setUint8(0, 2) // mode: 2=continue
                    this.#sendCommand(command, historyConfigDV)
                }

                return replyPromise
            }
        }
        let replyPromise = this.#waitForReply(command).then(getOneRecord)

        await this.#sendCommand(command, historyConfigDV)
        return replyPromise
    }

    /**
     * Generic function to delete history data from the watch
     * @param {number} command - command to delete history for, as a number (should fit within 1 byte)
     * @param {Date} fromDate - date from which to start deleting, if not provided, deletes all data
     * @returns {Promise<void>} - resolves when the command is sent and reply is received
     */
    async #deleteHistory (command, fromDate) {
        let replyPromise = this.#waitForReply(command).then((btvalues) => {
            console.log('Detailed activity history deleted', btvalues)
            return
        })

        let historyConfigDV = new DataView(new ArrayBuffer(9))
        historyConfigDV.setUint8(0, 0x99) // mode: 0=start, 2=continue, 0x99=delete

        if (fromDate) {
            let yearPost2k = fromDate.getFullYear() - 2000
            historyConfigDV.setUint8(3, this.#fromNumAsDecToNumAsHex(yearPost2k))

            let monthFrom1 = fromDate.getMonth() + 1
            historyConfigDV.setUint8(4, this.#fromNumAsDecToNumAsHex(monthFrom1))

            let day = fromDate.getDate()
            historyConfigDV.setUint8(5, this.#fromNumAsDecToNumAsHex(day))

            let hour = fromDate.getHours()
            historyConfigDV.setUint8(6, this.#fromNumAsDecToNumAsHex(hour))

            let minutes = fromDate.getMinutes()
            historyConfigDV.setUint8(7, this.#fromNumAsDecToNumAsHex(minutes))

            let seconds = fromDate.getSeconds()
            historyConfigDV.setUint8(8, this.#fromNumAsDecToNumAsHex(seconds))
        }

        await this.#sendCommand(command, historyConfigDV)
        return replyPromise
    }


    /**
     * @typedef {Object} DetailedActivity - summary of detailed activity
     * @property {number} recordCount - count of the record
     * @property {number} year - year
     * @property {number} month - month (1-12)
     * @property {number} day - day of the month
     * @property {number} hour - hour (0-23)
     * @property {number} minutes - minutes (0-59)
     * @property {number} seconds - seconds (0-59)
     * @property {number} steps - number of steps
     * @property {number} calories - calories burned
     * @property {number} distance - distance in meters
     * @property {Array<number>} detailSteps - array of step details, each element is the number of steps per minute, 10 elements in total
     */

    /**
    * Queries detailed activity data
    * @param {Date} fromDate - date from which to start querying, if not provided, queries all data
    * @returns {Promise<Array<DetailedActivity>} - array of activity records
    */
    async getDetailedActivityHistory (fromDate) {

        return this.#getHistory(
            CMDS.getDetailedActivityHistory,
            fromDate,
            25, // record size is 25 bytes
            (btvalues) => {
                // structure of an activity record:
                // byte 0 = command
                // byte 1 = record counter if 0xff = no more records (end record)
                // byte 2 = always 0 ?
                // byte 3 = year (minus 2000)
                // byte 4 = month
                // byte 5 = day of month
                // byte 6 = hour
                // byte 7 = minutes
                // byte 8 = seconds
                // bytes 9-10 = step count
                // bytes 11-12 = calories (x 100)
                // bytes 13-14 = distance (x 100)
                // bytes 15-24 = detail step, one uitn8 each, 10 bytes total

                let detailSteps = []
                for (let j = 0; j < 10; j++) {
                    detailSteps.push(btvalues.getUint8(15 + j))
                }
                /**
                 * @type {DetailedActivity}
                 */
                let activityRecord = {
                    recordCount: btvalues.getUint8(1),
                    year: 2000 + this.#fromNumAsHexToNumAsDec(btvalues.getUint8(3)),
                    month: this.#fromNumAsHexToNumAsDec(btvalues.getUint8(4)),
                    day: this.#fromNumAsHexToNumAsDec(btvalues.getUint8(5)),
                    hour: this.#fromNumAsHexToNumAsDec(btvalues.getUint8(6)),
                    minutes: this.#fromNumAsHexToNumAsDec(btvalues.getUint8(7)),
                    seconds: this.#fromNumAsHexToNumAsDec(btvalues.getUint8(8)),
                    steps: btvalues.getUint16(9, true), // 16 bits u integer, little endian
                    calories: btvalues.getUint16(11, true) / 100,
                    distance: btvalues.getUint16(13, true) / 100,
                    detailSteps: detailSteps
                }
                console.log('activity sample ' + activityRecord.year + '-' + activityRecord.month + '-' + activityRecord.day + 'T' + activityRecord.hour + ':' + activityRecord.minutes + ':' + activityRecord.seconds, activityRecord)
                return activityRecord
            })
    }

    /**
     * Deletes detailed activity history from the watch
     * @param {Date} fromDate - date from which to start deleting, if not provided, deletes all data
     * @returns {Promise<void>} - resolves when the command is sent and reply is received
     */
    async deleteDetailedActivityHistory (fromDate) {
        return this.#deleteHistory(CMDS.getDetailedActivityHistory, fromDate)
    }

    /**
     * @typedef {Object} DetailedHR - detailed heart rate record
     * @property {number} recordCount - count of the record
     * @property {number} year - year
     * @property {number} month - month (1-12)
     * @property {number} day - day of the month
     * @property {number} hour - hour (0-23)
     * @property {number} minutes - minutes (0-59)
     * @property {number} seconds - seconds (0-59)
     * @property {Array<number>} hrs - each element is the heart rate in bpm, 15 elements in total
     */

    /**
     * Queries detailed heart rate history.
     * WARNING: this methods does not seem to work properly with the latest firmware version.
     * @param {Date} fromDate - date from which to start querying, if not provided, queries all data
     * @returns {Promise<Array<DetailedHR>>} - array of heart rate records
     */
    async getDetailedHRHistory (fromDate) {

        return this.#getHistory(
            CMDS.getDetailedHRHistory,
            fromDate,
            24, // record size is 24 bytes
            (btvalues) => {
                // structure of a HR record:
                // byte 0 = command
                // byte 1 = record counter, it is reset after 255
                // byte 2 = ?
                // byte 3 = year (minus 2000)
                // byte 4 = month
                // byte 5 = day of month
                // byte 6 = hour
                // byte 7 = minutes
                // byte 8 = seconds
                // bytes 9-23 = heart rate data, one uint8 each, 15 bytes total

                let hrs = []
                for (let j = 0; j < 15; j++) {
                    hrs.push(btvalues.getUint8(9 + j))
                }
                /**
                 * @type {DetailedHR}
                 */
                let activityRecord = {
                    recordCount: btvalues.getUint8(1),
                    year: 2000 + this.#fromNumAsHexToNumAsDec(btvalues.getUint8(3)),
                    month: this.#fromNumAsHexToNumAsDec(btvalues.getUint8(4)),
                    day: this.#fromNumAsHexToNumAsDec(btvalues.getUint8(5)),
                    hour: this.#fromNumAsHexToNumAsDec(btvalues.getUint8(6)),
                    minutes: this.#fromNumAsHexToNumAsDec(btvalues.getUint8(7)),
                    seconds: this.#fromNumAsHexToNumAsDec(btvalues.getUint8(8)),
                    hrs: hrs
                }
                console.log('hrs sample ' + activityRecord.year + '-' + activityRecord.month + '-' + activityRecord.day + 'T' + activityRecord.hour + ':' + activityRecord.minutes + ':' + activityRecord.seconds, activityRecord)
                return activityRecord

            })
    }

    /**
     * Deletes detailed HR history from the watch
     * @param {Date} fromDate - date from which to start deleting, if not provided, deletes all data
     * @returns {Promise<void>} - resolves when the command is sent and reply is received
     */
    async deleteDetailedHRHistory (fromDate) {
        return this.#deleteHistory(CMDS.getDetailedHRHistory, fromDate)
    }

    /**
     * @typedef {Object} HR - heart rate record
     * @property {number} recordCount - count of the record
     * @property {number} year - year
     * @property {number} month - month (1-12)
     * @property {number} day - day of the month
     * @property {number} hour - hour (0-23)
     * @property {number} minutes - minutes (0-59)
     * @property {number} seconds - seconds (0-59)
     * @property {number} hr - heart rate in bpm
     */

    /**
     * Gets the heart rate history
     * This is a simplified version of getDetailedHRHistory, which returns only the heart rate per sample
     * @param {Date} fromDate - date from which to start querying, if not provided, queries all data
     * @returns {Promise<Array<HR>>} - array of heart rate records
     */
    async getHRHistory (fromDate) {

        return this.#getHistory(
            CMDS.getHRHistory,
            fromDate,
            10, // record size is 10 bytes
            (btvalues) => {
                // structure of a HR record:
                // byte 0 = command
                // byte 1 = record counter if 0xff = no more records (end record)
                // byte 2 = ?
                // byte 3 = year (minus 2000)
                // byte 4 = month
                // byte 5 = day of month
                // byte 6 = hour
                // byte 7 = minutes
                // byte 8 = seconds
                // bytes 9 = heart rate

                /**
                 * @type {HR}
                 */
                let activityRecord = {
                    recordCount: btvalues.getUint8(1),
                    year: 2000 + this.#fromNumAsHexToNumAsDec(btvalues.getUint8(3)),
                    month: this.#fromNumAsHexToNumAsDec(btvalues.getUint8(4)),
                    day: this.#fromNumAsHexToNumAsDec(btvalues.getUint8(5)),
                    hour: this.#fromNumAsHexToNumAsDec(btvalues.getUint8(6)),
                    minutes: this.#fromNumAsHexToNumAsDec(btvalues.getUint8(7)),
                    seconds: this.#fromNumAsHexToNumAsDec(btvalues.getUint8(8)),
                    hr: btvalues.getUint8(9)
                }
                console.log('hrs sample ' + activityRecord.year + '-' + activityRecord.month + '-' + activityRecord.day + 'T' + activityRecord.hour + ':' + activityRecord.minutes + ':' + activityRecord.seconds, activityRecord)
                return activityRecord
            })
    }

    /**
    * Deletes HR history from the watch
    * @param {Date} fromDate - date from which to start deleting, if not provided, deletes all data
    * @returns {Promise<void>} - resolves when the command is sent and reply is received
    */
    async deleteHRHistory (fromDate) {
        return this.#deleteHistory(CMDS.getHRHistory, fromDate)
    }

    /**
     * @typedef {Object} HRV - heart rate variability record
     * @property {number} recordCount - count of the record
     * @property {number} year - year
     * @property {number} month - month (1-12)
     * @property {number} day - day of the month
     * @property {number} hour - hour (0-23)
     * @property {number} minutes - minutes (0-59)
     * @property {number} seconds - seconds (0-59)
     * @property {number} hrv - heart rate variability in ms
     * @property {number} vascularAge - vascular age in years
     * @property {number} hr - heart rate in bpm
     * @property {number} stressLevel - stress level
     * @property {number} highBP - high blood pressure
     * @property {number} lowBP - low blood pressure
     */

    /**
     
     * Gets the HRV history
     * @param {Date} fromDate - date from which to start querying, if not provided, queries all data
     * @returns {Promise<Array<HRV>>} - array of HRV records
     */
    async getHRVHistory (fromDate) {
        return this.#getHistory(
            CMDS.getHRVHistory,
            fromDate,
            15, // record size is 15 bytes
            (btvalues) => {
                // structure of a HRV record:
                // byte 0 = command
                // byte 1 = record counter
                // byte 2 = ?
                // byte 3 = year (minus 2000)
                // byte 4 = month
                // byte 5 = day of month
                // byte 6 = hour
                // byte 7 = minutes
                // byte 8 = seconds
                // bytes 9 = HRV value
                // byte 10 = vascular age
                // byte 11 = heart rate
                // byte 12 = stress level
                // byte 13 = high BP
                // byte 14 = low BP

                /**
                 * @type {HRV}
                 */
                let activityRecord = {
                    recordCount: btvalues.getUint8(1),
                    year: 2000 + this.#fromNumAsHexToNumAsDec(btvalues.getUint8(3)),
                    month: this.#fromNumAsHexToNumAsDec(btvalues.getUint8(4)),
                    day: this.#fromNumAsHexToNumAsDec(btvalues.getUint8(5)),
                    hour: this.#fromNumAsHexToNumAsDec(btvalues.getUint8(6)),
                    minutes: this.#fromNumAsHexToNumAsDec(btvalues.getUint8(7)),
                    seconds: this.#fromNumAsHexToNumAsDec(btvalues.getUint8(8)),
                    hrv: btvalues.getUint8(9),
                    vascularAge: btvalues.getUint8(10),
                    hr: btvalues.getUint8(11),
                    stressLevel: btvalues.getUint8(12),
                    highBP: btvalues.getUint8(13),
                    lowBP: btvalues.getUint8(14)
                }
                console.log('hrv sample ' + activityRecord.year + '-' + activityRecord.month + '-' + activityRecord.day + 'T' + activityRecord.hour + ':' + activityRecord.minutes + ':' + activityRecord.seconds, activityRecord)
                return activityRecord
            })
    }

    /**
     * Deletes HRV history from the watch
     * @param {Date} fromDate - date from which to start deleting, if not provided, deletes all data
     * @returns {Promise<void>} - resolves when the command is sent and reply is received
     */
    async deleteHRVHistory (fromDate) {
        return this.#deleteHistory(CMDS.getHRVHistory, fromDate)
    }


    /**
     * Gets the temperature history
     * @param {Date} fromDate - date from which to start querying, if not provided, queries all data
     * @returns {Promise<Array<Temperature>>} - array of temperature records
     */
    async getTemperatureHistory (fromDate) {
        return this.#getHistory(
            CMDS.getTemperatureHistory,
            fromDate,
            11,
            (btvalues) => {
                // structure of a temperature record:
                // byte 0 = command
                // byte 1 = record counter if 0xff = no more records (end record)
                // byte 2 = ?
                // byte 3 = year (minus 2000)
                // byte 4 = month
                // byte 5 = day of month
                // byte 6 = hour
                // byte 7 = minutes
                // byte 8 = seconds
                // bytes 9-10 = temperature in Celsius * 10, little endian

                /**
                 * @type {Temperature}
                 */
                let activityRecord = {
                    recordCount: btvalues.getUint8(1),
                    year: 2000 + this.#fromNumAsHexToNumAsDec(btvalues.getUint8(3)),
                    month: this.#fromNumAsHexToNumAsDec(btvalues.getUint8(4)),
                    day: this.#fromNumAsHexToNumAsDec(btvalues.getUint8(5)),
                    hour: this.#fromNumAsHexToNumAsDec(btvalues.getUint8(6)),
                    minutes: this.#fromNumAsHexToNumAsDec(btvalues.getUint8(7)),
                    seconds: this.#fromNumAsHexToNumAsDec(btvalues.getUint8(8)),
                    temperature: btvalues.getInt16(9, true) / 10
                }
                console.log('temperature sample ' + activityRecord.year + '-' + activityRecord.month + '-' + activityRecord.day + 'T' + activityRecord.hour + ':' + activityRecord.minutes + ':' + activityRecord.seconds, activityRecord)
                return activityRecord
            })
    }

    /**
     * Deletes temperature history from the watch
     * @param {Date} fromDate - date from which to start deleting, if not provided, deletes all data
     * @returns {Promise<void>} - resolves when the command is sent and reply is received
     */
    async deleteTemperatureHistory (fromDate) {
        return this.#deleteHistory(CMDS.getTemperatureHistory, fromDate)
    }


    /**
     * @typedef {Object} SPO2 - blood oxygen saturation record
     * @property {number} recordCount - count of the record
     * @property {number} year - year
     * @property {number} month - month (1-12)
     * @property {number} day - day of the month
     * @property {number} hour - hour (0-23)
     * @property {number} minutes - minutes (0-59)
     * @property {number} seconds - seconds (0-59)
     * @property {number} spo2 - blood oxygen saturation in percentage
     */

    /**
     * Gets the SPO2 history
     * @param {Date} fromDate - date from which to start querying, if not provided, queries all data
     * @returns {Promise<Array<SPO2>>} - array of SPO2 records
     */
    async getSPO2History (fromDate) {
        return this.#getHistory(
            CMDS.getSPO2History,
            fromDate,
            10,
            (btvalues) => {
                // structure of a SPO2 record:
                // byte 0 = command
                // byte 1 = record counter if 0xff = no more records (end record)
                // byte 2 = ?
                // byte 3 = year (minus 2000)
                // byte 4 = month
                // byte 5 = day of month
                // byte 6 = hour
                // byte 7 = minutes
                // byte 8 = seconds
                // bytes 9 = SPO2 value

                /**
                 * @type {SPO2}
                 */
                let activityRecord = {
                    recordCount: btvalues.getUint8(1),
                    year: 2000 + this.#fromNumAsHexToNumAsDec(btvalues.getUint8(3)),
                    month: this.#fromNumAsHexToNumAsDec(btvalues.getUint8(4)),
                    day: this.#fromNumAsHexToNumAsDec(btvalues.getUint8(5)),
                    hour: this.#fromNumAsHexToNumAsDec(btvalues.getUint8(6)),
                    minutes: this.#fromNumAsHexToNumAsDec(btvalues.getUint8(7)),
                    seconds: this.#fromNumAsHexToNumAsDec(btvalues.getUint8(8)),
                    spo2: btvalues.getUint8(9)
                }
                console.log('spo2 sample ' + activityRecord.year + '-' + activityRecord.month + '-' + activityRecord.day + 'T' + activityRecord.hour + ':' + activityRecord.minutes + ':' + activityRecord.seconds, activityRecord)
                return activityRecord
            })
    }

    /**
     * Deletes SPO2 history from the watch
     * @param {Date} fromDate - date from which to start deleting, if not provided, deletes all data
     * @returns {Promise<void>} - resolves when the command is sent and reply is received
     */
    async deleteSPO2History (fromDate) {
        return this.#deleteHistory(CMDS.getSPO2History, fromDate)
    }


    /**
     * @typedef {Object} DetailedSleep - detailed sleep record (V8 only, command 0x6B)
     * @property {number} recordCount - count of the record
     * @property {number} year - year
     * @property {number} month - month (1-12)
     * @property {number} day - day of the month
     * @property {number} hour - hour (0-23)
     * @property {number} minutes - minutes (0-59)
     * @property {number} seconds - seconds (0-59)
     * @property {number} sleepLength - byte 9 of the record, as sent: minutes of sleep in the record (120 for a full record).
     *   Some records have a few more valid values after sleepLength (e.g. 86 followed by 4 values of 4, then padding).
     * @property {number} sleepStageDurationMins - minutes covered by each element of sleepStages and activity (1, verified: full records
     *   hold 120 values and start 120 minutes apart)
     * @property {Array<number>} sleepStages - sleep stage per minute: 1 = deep sleep, 2 = light sleep, 3 = REM, any other value = awake
     *   (V8.xlsx). Seen on hardware: 4 at the start / end of sleep periods, and single 10 or 15 values as first element of a record.
     * @property {Array<number>} activity - activity level per period, 0-15 (4 bits; V8.xlsx says 0-255 but the SDK reads 4-bit values)
     */

    /**
     * Queries detailed sleep data: sleep stage and activity per period (V8 only).
     * Record layout, from the V8 SDK (ResolveUtil.getObtainDetailedSleepData), 130 bytes:
     * byte 0 = command, byte 1 = record counter, byte 2 = ?, bytes 3-8 = date (BCD, YY MM DD hh mm ss), byte 9 = sleep length,
     * bytes 10-69 = sleep stages, bytes 70-129 = activity, each byte holding 2 values of 4 bits (high nibble first).
     * The SDK reads min(sleepLength, 60) bytes, treating sleepLength as bytes, but it is in minutes (1 value per minute). Valid values can
     * follow sleepLength, so all 120 values are read and only the trailing zero padding is removed.
     * @param {Date} fromDate - date from which to start querying, if not provided, queries all data
     * @returns {Promise<Array<DetailedSleep>>} - array of detailed sleep records
     */
    async getDetailedSleepHistory (fromDate) {
        // 2 values per byte, high nibble first
        const readNibbles = (dv, offset, nBytes) => {
            const out = []
            for (let i = 0; i < nBytes; i++) {
                const b = dv.getUint8(offset + i)
                out.push(b >> 4, b & 0x0f)
            }
            return out
        }

        return this.#getHistory(
            CMDS.getDetailedSleepHistory,
            fromDate,
            130, // record size is 130 bytes
            (btvalues) => {
                const sleepLength = btvalues.getUint8(9)
                const sleepStages = readNibbles(btvalues, 10, 60)
                // remove the zero padding at the end of the record (keep at least sleepLength values)
                let nValues = sleepStages.length
                while (nValues > Math.min(sleepLength, 120) && sleepStages[nValues - 1] === 0) nValues--

                /**
                 * @type {DetailedSleep}
                 */
                let sleepRecord = {
                    recordCount: btvalues.getUint8(1),
                    year: 2000 + this.#fromNumAsHexToNumAsDec(btvalues.getUint8(3)),
                    month: this.#fromNumAsHexToNumAsDec(btvalues.getUint8(4)),
                    day: this.#fromNumAsHexToNumAsDec(btvalues.getUint8(5)),
                    hour: this.#fromNumAsHexToNumAsDec(btvalues.getUint8(6)),
                    minutes: this.#fromNumAsHexToNumAsDec(btvalues.getUint8(7)),
                    seconds: this.#fromNumAsHexToNumAsDec(btvalues.getUint8(8)),
                    sleepLength,
                    sleepStageDurationMins: 1,
                    sleepStages: sleepStages.slice(0, nValues),
                    activity: readNibbles(btvalues, 70, 60).slice(0, nValues)
                }
                console.log('detailed sleep sample ' + sleepRecord.year + '-' + sleepRecord.month + '-' + sleepRecord.day + 'T' + sleepRecord.hour + ':' + sleepRecord.minutes + ':' + sleepRecord.seconds, sleepRecord)
                return sleepRecord
            })
    }

    /**
     * Deletes detailed sleep history from the bracelet (V8 only)
     * @param {Date} fromDate - date from which to start deleting, if not provided, deletes all data
     * @returns {Promise<void>} - resolves when the command is sent and reply is received
     */
    async deleteDetailedSleepHistory (fromDate) {
        return this.#deleteHistory(CMDS.getDetailedSleepHistory, fromDate)
    }

    // ---------------- PPI history ----------------

    /**
     * @typedef {Object} PPIRecord - pulse-to-pulse intervals (beat-by-beat, from the PPG) recorded by the bracelet
     * @property {number} serialNumber - record number (bytes 1-2, little endian)
     * @property {number} year
     * @property {number} month
     * @property {number} day
     * @property {number} hour
     * @property {number} minutes
     * @property {number} seconds
     * @property {Array<number>} ppi - intervals between consecutive beats (presumably ms), trailing zero padding removed
     * @property {number} blockCount - byte 9 (skipped by the SDK): number of packets of the measurement this record belongs to (2 and 6 seen)
     * @property {number} blockIndex - byte 10 (skipped by the SDK): index of this packet within the measurement; packets sharing the
     *   same date come with decreasing index (blockCount - 1 ... 0); the highest index was the only one with fewer values (probably the last block)
     * @property {number} packetLength - length of the packet carrying the record
     */

    /**
     * Gets the PPI history (V8 only).
     * From the V8 SDK (BleSDK.GetPPI, ResolveUtil.getppiData): command 0x63 as the other histories (mode 0 / 2 / 0x99 + BCD date),
     * each packet is one record of variable length: byte 0 = 0x63, bytes 1-2 = serial number (LE), bytes 3-8 = date (BCD),
     * bytes 9-10 = ?, then 16-bit little endian PPI values until the end of the packet. The end is a packet whose last byte is 0xff.
     * Seen on hardware (2026-11-26): 123-byte packets (56 values); one measurement every 5 minutes, split in 6 packets with the same date,
     * byte 9 = number of packets of the measurement (6, also 2 seen) and byte 10 counting down to 0; newest measurement first. The values look like ms between beats (650-850 at rest),
     * with outliers (missed beats, motion) and, in the shorter block, some implausible values at the end (e.g. 4390, 17959, 15, 1):
     * they are kept as sent: no filtering is done here, the application gets all the data (only the zero padding at the end is removed).
     * @param {Date} fromDate - date from which to start querying, if not provided, queries all data
     * @returns {Promise<Array<PPIRecord>>} - array of PPI records
     */
    async getPPIHistory (fromDate) {
        return this.#getHistory(CMDS.getPPIHistory, fromDate, 0, (btvalues) => {
            const ppi = []
            for (let i = 11; i + 1 < btvalues.byteLength; i += 2) ppi.push(btvalues.getUint16(i, true))
            while (ppi.length && ppi[ppi.length - 1] === 0) ppi.pop()
            /** @type {PPIRecord} */
            const record = {
                serialNumber: btvalues.getUint16(1, true),
                year: 2000 + this.#fromNumAsHexToNumAsDec(btvalues.getUint8(3)),
                month: this.#fromNumAsHexToNumAsDec(btvalues.getUint8(4)),
                day: this.#fromNumAsHexToNumAsDec(btvalues.getUint8(5)),
                hour: this.#fromNumAsHexToNumAsDec(btvalues.getUint8(6)),
                minutes: this.#fromNumAsHexToNumAsDec(btvalues.getUint8(7)),
                seconds: this.#fromNumAsHexToNumAsDec(btvalues.getUint8(8)),
                ppi,
                blockCount: btvalues.getUint8(9),
                blockIndex: btvalues.getUint8(10),
                packetLength: btvalues.byteLength
            }
            console.log('PPI record ' + record.serialNumber + ' (' + btvalues.byteLength + ' bytes): ' + this.#toHex(btvalues))
            return record
        })
    }

    /**
     * Deletes the PPI history from the bracelet (V8 only)
     * @param {Date} fromDate - date from which to start deleting, if not provided, deletes all data
     * @returns {Promise<void>} - resolves when the command is sent and reply is received
     */
    async deletePPIHistory (fromDate) {
        return this.#deleteHistory(CMDS.getPPIHistory, fromDate)
    }

    // ---------------- Live ECG ----------------
    // Flow from the V8 Android SDK 8.0 demo (ECGActivity):
    //   start: 0x28 [4, 1, 0, durLSB, durMSB, 1] (SetDeviceMeasurementWithType(ECG, 50*1000, true))
    //          then 0x07 [1] (setECGRealtimeDuringHRVEnabled(true))
    //   data:  0x07 notifications longer than 16 bytes: [0x07, packet counter, 24-bit LE samples...]
    //   stop:  same two commands with 0 instead of 1
    // Seen on hardware (2026-11-25, Chrome): acks 28 04 00.. and 07 00 01..; 244-byte 0x07 packets = 2-byte header,
    //   80 samples, 2 trailing zero bytes; counter increments by 1; 240-320 Hz in 1 s windows (true rate ~250-256 Hz).
    //   With the default duration (50000) it did not stop by itself after ~90 s, so the unit is not ms (or it is ignored).
    //   With duration 60 it stopped by itself after 60 s (184 packets, 14720 samples): the duration is in seconds.
    //   The start of 0x28 is acknowledged by 28 04 00.. (all zeros), the stop commands are acknowledged too.
    // Still unknown: sample format (signed or not; values seen so far are between 0x03xxxx and 0x3Exxxx).

    /**
     * @typedef {Object} V8ECGHR - values the bracelet may send in 0x28 packets during the ECG measurement (layout guessed from the other 0x28 types)
     * @property {number} hr - heart rate (byte 2)
     * @property {number} hrv - HRV (byte 4)
     * @property {string} raw - whole packet in hex, as the layout is not documented
     */

    /**
     * ECG sampling rate. Not documented by the SDK: 257.1 Hz measured on packet arrival over a 60 s recording (2026-11-25)
     */
    static ECG_SAMPLE_RATE = 256

    /**
     * Duration sent by the SDK demo (50*1000, the SDK calls the parameter "second"), used when no duration is given
     */
    static ECG_DEFAULT_DURATION = 50000

    // if no ECG packet arrives for this long after the first one, the measurement is considered ended by the bracelet
    static #ECG_IDLE_TIMEOUT_MS = 3000

    #ecgIdleTimer = null
    #ecgPacketCount = 0
    #ecgLastPacketId = null

    #toHex (btvalues) {
        const out = []
        for (let i = 0; i < btvalues.byteLength; i++) out.push(btvalues.getUint8(i).toString(16).padStart(2, '0'))
        return out.join(' ')
    }

    /**
     * Parses an ECG packet as done by the SDK (ResolveUtil.getECG): 24-bit little endian unsigned samples starting at byte 2
     * @param {DataView} btvalues - packet
     * @returns {Array<number>} samples, as sent by the bracelet
     */
    #parseECGSamples (btvalues) {
        const n = Math.floor((btvalues.byteLength - 2) / 3)
        const samples = new Array(Math.max(n, 0))
        for (let i = 0; i < n; i++) {
            const idx = 2 + 3 * i
            samples[i] = btvalues.getUint8(idx) | (btvalues.getUint8(idx + 1) << 8) | (btvalues.getUint8(idx + 2) << 16)
        }
        return samples
    }

    /**
     * Builds the 0x28 ECG command data
     * @param {boolean} open - start or stop
     * @param {number} duration - value written in bytes 4-5
     * @returns {DataView}
     */
    #ecgMeasurementDV (open, duration) {
        // data starts at byte 1 of the command
        const dv = new DataView(new ArrayBuffer(6))
        dv.setUint8(0, 4) // type: ECG
        dv.setUint8(1, open ? 1 : 0)
        dv.setUint16(3, duration, true) // bytes 4-5 of the command
        dv.setUint8(5, 1) // byte 6 of the command, always 1 for ECG in the SDK
        return dv
    }

    #ecgSwitchDV (open) {
        const dv = new DataView(new ArrayBuffer(1))
        dv.setUint8(0, open ? 1 : 0)
        return dv
    }

    #clearECGState () {
        if (this.#ecgIdleTimer) clearTimeout(this.#ecgIdleTimer)
        this.#ecgIdleTimer = null
        delete this.#streamCallbacks[CMDS.ecgStream]
        delete this.#streamCallbacks[CMDS.measurement]
    }

    #ecgDuration = JStyleV8.ECG_DEFAULT_DURATION

    // sends the two stop commands, without waiting for replies (none is documented)
    async #sendECGStop () {
        await this.#sendCommand(CMDS.measurement, this.#ecgMeasurementDV(false, this.#ecgDuration))
        await this.#sendCommand(CMDS.ecgStream, this.#ecgSwitchDV(false))
    }

    /**
     * Starts the live ECG measurement, as the V8 SDK demo does (0x28 type 4 + 0x07).
     * Same signature as JStyle2025.startECGStream.
     * @param {Object} callbacks
     * @param {Function} [callbacks.onECG] - called with an array of raw samples (as sent by the bracelet) for each packet
     * @param {Function} [callbacks.onHR] - called with a V8ECGHR object for each 0x28 packet received during the ECG
     * @param {Function} [callbacks.onStatus] - not used by the V8 (kept for compatibility with the 2025 driver)
     * @param {Function} [callbacks.onEnd] - called when the bracelet stops sending ECG data by itself
     * @param {number} [callbacks.durationSec] - duration in seconds (1-65535), written in bytes 4-5 (little endian); the bracelet stops by
     *   itself at the end (verified with 60 s). Defaults to the SDK demo value (ECG_DEFAULT_DURATION = 50000 s, i.e. no practical limit).
     * @returns {Promise<void>} - resolves when the commands are sent (the bracelet does not confirm them, as far as documented)
     */
    async startECGStream ({ onECG, onHR, onStatus, onEnd, durationSec } = {}) {
        const duration = durationSec ?? JStyleV8.ECG_DEFAULT_DURATION
        if (!Number.isInteger(duration) || duration < 1 || duration > 0xffff) {
            throw new Error('Duration must be an integer between 1 and 65535')
        }
        this.#ecgDuration = duration
        this.#ecgPacketCount = 0
        this.#ecgLastPacketId = null

        const endedByDevice = () => {
            console.log('No ECG data for ' + JStyleV8.#ECG_IDLE_TIMEOUT_MS + ' ms after ' + this.#ecgPacketCount + ' packets: measurement ended by the bracelet')
            this.#clearECGState()
            // ignore the acknowledgements of the stop commands
            this.#streamCallbacks[CMDS.ecgStream] = () => {}
            this.#streamCallbacks[CMDS.measurement] = () => {}
            this.#sendECGStop().catch((err) => console.warn('Could not send the ECG stop commands', err))
            if (onEnd) onEnd()
        }

        // register the stream handlers before starting, so that no packet is lost
        this.#streamCallbacks[CMDS.ecgStream] = (btvalues) => {
            if (btvalues.byteLength <= 16) {
                // the SDK ignores these: probably the acknowledgement of the 0x07 command
                console.log('ECG 0x07 short packet (ack?): ' + this.#toHex(btvalues))
                return
            }
            this.#ecgPacketCount++
            const packetId = btvalues.getUint8(1)
            if (this.#ecgPacketCount <= 5) {
                console.log('ECG packet ' + this.#ecgPacketCount + ' (' + btvalues.byteLength + ' bytes): ' + this.#toHex(btvalues))
            }
            if (this.#ecgLastPacketId !== null && packetId !== ((this.#ecgLastPacketId + 1) & 0xff)) {
                console.warn('ECG packet counter jumped from ' + this.#ecgLastPacketId + ' to ' + packetId + ' (lost packets?)')
            }
            this.#ecgLastPacketId = packetId

            if (this.#ecgIdleTimer) clearTimeout(this.#ecgIdleTimer)
            this.#ecgIdleTimer = setTimeout(endedByDevice, JStyleV8.#ECG_IDLE_TIMEOUT_MS)

            if (onECG) onECG(this.#parseECGSamples(btvalues))
        }
        this.#streamCallbacks[CMDS.measurement] = (btvalues) => {
            console.log('0x28 packet during ECG: ' + this.#toHex(btvalues))
            // the acknowledgement of the start (28 04 00 ...) has no values
            if (onHR && btvalues.byteLength >= 5 && (btvalues.getUint8(2) > 0 || btvalues.getUint8(4) > 0)) {
                onHR({ hr: btvalues.getUint8(2), hrv: btvalues.getUint8(4), raw: this.#toHex(btvalues) })
            }
        }

        try {
            await this.#sendCommand(CMDS.measurement, this.#ecgMeasurementDV(true, duration))
            await this.#sendCommand(CMDS.ecgStream, this.#ecgSwitchDV(true))
        } catch (err) {
            this.#clearECGState()
            throw err || new Error('Could not send the ECG start commands')
        }
    }

    /**
     * Stops the live ECG measurement (same two commands as the start, with 0 instead of 1)
     * @returns {Promise<void>} - resolves when the commands are sent
     */
    async stopECGStream () {
        // ignore packets arriving after the stop
        this.#clearECGState()
        this.#streamCallbacks[CMDS.ecgStream] = () => {}
        this.#streamCallbacks[CMDS.measurement] = () => {}
        try {
            await this.#sendECGStop()
        } catch (err) {
            console.warn('Could not send the ECG stop commands', err)
        }
        console.log('ECG stopped after ' + this.#ecgPacketCount + ' packets')
    }


    // ---------------- On-demand measurement ----------------
    // From V8.xlsx (rows 11 and 22) and the SDK demo (RealTimeStepCountingActivity):
    //   0x28 [type, 1, 0, durLSB, durMSB] starts the measurement (type 2 = HR, 3 = SpO2), duration in seconds, > 30 s
    //   0x09 [1, tempEnable] (RealTimeStep) must be enabled too: its packets carry the HR and SpO2 values
    //   stop: the same commands with 0
    // Tested on hardware (2026-11-26):
    //   - the only 0x28 reply is an acknowledgement (28 02 00… / 28 03 00…), the values come in the 0x09 packets (~1 per second)
    //   - HR / SpO2 are 0 for the first 10-15 s; an HR measurement leaves SpO2 at 0
    //   - the bracelet sends no end message and keeps measuring past the duration: the driver stops it (duration + 5 s)
    //   - temperature is sent even with tempEnable = 0
    //   - 0x09 packets are 32 bytes: bytes 25-27 look like more SpO2 values, byte 28 alternates 0x32 / 0x33 during SpO2,
    //     bytes 30-31 change during HR; meaning unknown, not parsed
    //   - type 1 (HRV) is NOT supported: acknowledged with byte 10 = 1, then no values and no result,
    //     even with a finger on the electrode (V8.xlsx and the demo also only use HR and SpO2). HRV comes from the automatic mode only.

    /**
     * @typedef {Object} MeasurementData
     * @property {string} source - 'measurement' for 0x28 packets, 'realtime' for 0x09 (real-time mode) packets
     * @property {number} type - measurement type that is running (2 = HR, 3 = SpO2)
     * @property {number} hr - heart rate (bpm)
     * @property {number} [spo2] - blood oxygen (%)
     * @property {number} [hrv] - HRV (0x28 packets only, always 0 so far: they are only acknowledgements)
     * @property {number} [stress] - stress level (0x28 packets only, as hrv)
     * @property {number} [highBP] - systolic blood pressure (0x28 packets only, as hrv)
     * @property {number} [lowBP] - diastolic blood pressure (0x28 packets only, as hrv)
     * @property {number} [steps] - steps (real-time packets only)
     * @property {number} [calories] - kcal (real-time packets only)
     * @property {number} [distance] - km (real-time packets only)
     * @property {number} [temperature] - °C (real-time packets only)
     * @property {boolean} completed - always false: the bracelet does not signal the end (kept for compatibility with JStyle2025)
     * @property {string} raw - whole packet as hex, for debugging
     */

    /**
     * Measurement types supported by the on-demand measurement (SDK SetDeviceMeasurementWithType).
     * HRV (1) is not supported by the V8 (see above).
     */
    static MEASUREMENT_TYPES = { HR: 2, SPO2: 3 }

    /**
     * Default measurement duration in seconds (V8.xlsx: must be greater than 30 s for HR and SpO2)
     */
    static MEASUREMENT_DEFAULT_DURATION = 60

    #measurementTimer = null
    #measurementDuration = JStyleV8.MEASUREMENT_DEFAULT_DURATION

    /**
     * Parses a 0x28 packet (same layout as the 2025, as parsed by the V8 SDK)
     * @param {DataView} btvalues - packet
     * @param {number} type - running measurement type
     * @returns {MeasurementData}
     */
    #parseMeasurement (btvalues, type) {
        const byte = (i) => (i < btvalues.byteLength ? btvalues.getUint8(i) : 0)
        return {
            source: 'measurement',
            type,
            completed: false,
            hr: byte(2),
            spo2: byte(3),
            hrv: byte(4),
            stress: byte(5),
            highBP: byte(6),
            lowBP: byte(7),
            raw: this.#toHex(btvalues)
        }
    }

    /**
     * Parses a real-time mode packet (0x09), as the SDK (ResolveUtil.getActivityData):
     * bytes 1-4 steps, 5-8 calories*100, 9-12 distance*100 (km), 13-16 exercise time (s), 17-20 active minutes (all little endian),
     * byte 21 HR, bytes 22-23 temperature*10 (little endian), byte 24 SpO2
     * @param {DataView} btvalues - packet
     * @param {number} type - running measurement type
     * @returns {MeasurementData}
     */
    #parseRealTime (btvalues, type) {
        const data = { source: 'realtime', type, completed: false, raw: this.#toHex(btvalues) }
        if (btvalues.byteLength >= 25) {
            data.steps = btvalues.getUint32(1, true)
            data.calories = btvalues.getUint32(5, true) / 100
            data.distance = btvalues.getUint32(9, true) / 100
            data.exerciseMinutes = Math.floor(btvalues.getUint32(13, true) / 60)
            data.activeMinutes = btvalues.getUint32(17, true)
            data.hr = btvalues.getUint8(21)
            data.temperature = btvalues.getUint16(22, true) / 10
            data.spo2 = btvalues.getUint8(24)
        }
        return data
    }

    #measurementDV (type, open, duration) {
        const dv = new DataView(new ArrayBuffer(5))
        dv.setUint8(0, type)
        dv.setUint8(1, open ? 1 : 0)
        dv.setUint16(3, duration, true) // bytes 4-5 of the command
        return dv
    }

    #realTimeDV (enable) {
        const dv = new DataView(new ArrayBuffer(2))
        dv.setUint8(0, enable ? 1 : 0)
        dv.setUint8(1, 0) // temperature not enabled
        return dv
    }

    /**
     * Starts an on-demand measurement on the bracelet, together with the real-time mode that carries the values.
     * Same signature as JStyle2025.startMeasurement, plus the V8 options.
     * @param {number} type - 2 = HR, 3 = SpO2 (see JStyleV8.MEASUREMENT_TYPES; HRV is not supported by the V8)
     * @param {Function} [onData] - called with a MeasurementData object for each 0x28 or 0x09 packet
     * @param {Object} [options]
     * @param {number} [options.durationSec] - measurement duration in seconds, > 30 (default MEASUREMENT_DEFAULT_DURATION)
     * @param {Function} [options.onEnd] - called when the duration has elapsed (plus 5 s margin) and the measurement was stopped
     * @returns {Promise<void>} - resolves when the commands are sent
     */
    async startMeasurement (type, onData, { durationSec, onEnd } = {}) {
        if (type === 1) throw new Error('HRV measurement is not supported by the V8, use the automatic mode')
        if (!Object.values(JStyleV8.MEASUREMENT_TYPES).includes(type)) throw new Error('Measurement type must be 2 (HR) or 3 (SpO2)')
        const duration = durationSec ?? JStyleV8.MEASUREMENT_DEFAULT_DURATION
        if (!Number.isInteger(duration) || duration < 31 || duration > 0xffff) {
            throw new Error('Duration must be an integer between 31 and 65535 seconds')
        }
        this.#measurementDuration = duration

        this.#streamCallbacks[CMDS.measurement] = (btvalues) => {
            const data = this.#parseMeasurement(btvalues, type)
            console.log('Measurement 0x28 packet: ' + data.raw)
            if (onData) onData(data)
        }
        this.#streamCallbacks[CMDS.realTime] = (btvalues) => {
            const data = this.#parseRealTime(btvalues, type)
            console.log('Real-time 0x09 packet (' + btvalues.byteLength + ' bytes): ' + data.raw)
            if (onData) onData(data)
        }

        if (this.#measurementTimer) clearTimeout(this.#measurementTimer)
        // the end of the measurement is not documented: stop after the duration, with a margin
        this.#measurementTimer = setTimeout(async () => {
            this.#measurementTimer = null
            console.log('Measurement duration elapsed (' + duration + ' s), stopping')
            await this.stopMeasurement(type)
            if (onEnd) onEnd()
        }, (duration + 5) * 1000)

        try {
            await this.#sendCommand(CMDS.realTime, this.#realTimeDV(true))
            await this.#sendCommand(CMDS.measurement, this.#measurementDV(type, true, duration))
        } catch (err) {
            clearTimeout(this.#measurementTimer)
            this.#measurementTimer = null
            delete this.#streamCallbacks[CMDS.measurement]
            delete this.#streamCallbacks[CMDS.realTime]
            throw err
        }
    }

    /**
     * Stops an on-demand measurement and the real-time mode (same commands with 0)
     * @param {number} type - 2 = HR, 3 = SpO2
     * @returns {Promise<void>} - resolves when the commands are sent (no confirmation is awaited)
     */
    async stopMeasurement (type) {
        if (this.#measurementTimer) clearTimeout(this.#measurementTimer)
        this.#measurementTimer = null
        // ignore packets still in flight and the acknowledgements of the stop
        this.#streamCallbacks[CMDS.measurement] = () => { }
        this.#streamCallbacks[CMDS.realTime] = () => { }
        await this.#sendCommand(CMDS.measurement, this.#measurementDV(type, false, this.#measurementDuration))
        await this.#sendCommand(CMDS.realTime, this.#realTimeDV(false))
    }


    // ---------------- Live PPG ----------------
    // The V8 streams raw PPG only within the blood glucose test (V8.xlsx "Blood glucose test" and the SDK demo BloodGlucoseActivity):
    //   0x78 [1]            start; the bracelet replies 0x78 [status]: 0 = OK, 2 = battery below 10 %, 3 = in running mode
    //   0x78 [4, progress]  progress of the test (0-100 %), sent every second by the SDK demo (5 minutes): NOT needed, not sent here
    //   0x3A packets        raw PPG: 153 bytes = 3 header bytes + 50 x 24-bit big endian samples (203 bytes = 50 x 4 bytes)
    //   0x78 [3]            stops the PPG collection, 0x78 [5] exits the blood glucose test
    //   (0x78 [2, result] sends the server result to the bracelet: not used here)
    // Tested on hardware (2026-11-26, 60 s): works, clean pulse wave.
    //   - start reply 78 00 01..; every 0x78 command is acknowledged with 78 00 <mode> (byte 1 = status, byte 2 = mode echoed)
    //   - 0x3A packets are 203 bytes: [0x3A, counter (2 bytes, big endian), 50 x (00 + 24-bit big endian sample)]
    //   - one packet per second: 50 Hz (49.4 Hz measured on arrival, 59 packets in 60 s), no losses
    //   - samples around 0x22xxxx-0x24xxxx; the first packets can contain a lower step while the sensor settles
    //   - without the progress messages: 120 s and 300 s runs with no gaps (49.5-49.6 Hz measured, ~1 % clock tolerance)
    //   - at each start, around sample 20 of the first packets, ~3 samples drop to ~0x0E7xxx while the sensor resets:
    //     the samples before it are probably stale
    // Still unknown: whether the bracelet stops by itself after 300 s (the driver stops it at the duration).

    /**
     * PPG sampling rate: 50 samples per packet, one packet per second (49.4 Hz measured on arrival, 2026-11-26).
     * The SDK calls the raw mode with this rate "high sampling mode (50Hz PPG)".
     */
    static PPG_SAMPLE_RATE = 50

    /**
     * Default PPG duration in seconds (the SDK demo runs the blood glucose test for 5 minutes)
     */
    static PPG_DEFAULT_DURATION = 300

    static #PPG_START_STATUS = { 2: 'battery below 10 %', 3: 'the bracelet is in running mode' }

    #ppgTimer = null
    #ppgPacketCount = 0
    #ppgLastPacketId = null

    #ppgModeDV (mode, value = 0) {
        const dv = new DataView(new ArrayBuffer(2))
        dv.setUint8(0, mode)
        dv.setUint8(1, value)
        return dv
    }

    /**
     * Parses a 0x3A packet as the SDK does (BleSDK, case Bloodsugar_data): samples start at byte 3,
     * 24-bit big endian in 153-byte packets, 32-bit big endian in 203-byte packets (the V8 sends these, with the first byte always 0)
     * @param {DataView} btvalues - packet
     * @returns {Array<number>} samples, as sent by the bracelet
     */
    #parsePPGSamples (btvalues) {
        const len = btvalues.byteLength - 3
        const size = (btvalues.byteLength === 203 || (len % 3 !== 0 && len % 4 === 0)) ? 4 : 3
        const n = Math.floor(len / size)
        const samples = new Array(Math.max(n, 0))
        for (let i = 0; i < n; i++) {
            const idx = 3 + size * i
            samples[i] = size === 4
                ? btvalues.getUint32(idx, false)
                : (btvalues.getUint8(idx) << 16) | (btvalues.getUint8(idx + 1) << 8) | btvalues.getUint8(idx + 2)
        }
        return samples
    }

    #clearPPGState () {
        if (this.#ppgTimer) clearInterval(this.#ppgTimer)
        this.#ppgTimer = null
        // ignore packets still in flight and the replies to the stop commands
        this.#streamCallbacks[CMDS.ppgData] = () => { }
        this.#streamCallbacks[CMDS.ppgMode] = (btvalues) => console.log('0x78 packet after PPG stop: ' + this.#toHex(btvalues))
    }

    // stops the PPG collection (3) and exits the blood glucose test (5)
    async #sendPPGStop () {
        await this.#sendCommand(CMDS.ppgMode, this.#ppgModeDV(3))
        await this.#sendCommand(CMDS.ppgMode, this.#ppgModeDV(5))
    }

    /**
     * Starts the live PPG stream, through the blood glucose test of the bracelet (0x78 + 0x3A).
     * The progress messages sent by the SDK demo (0x78 [4, %]) are not needed and not sent.
     * @param {Object} callbacks
     * @param {Function} [callbacks.onPPG] - called with an array of raw samples (as sent by the bracelet) for each packet
     * @param {Function} [callbacks.onEnd] - called when the duration has elapsed and the stream was stopped
     * @param {number} [callbacks.durationSec] - duration in seconds (1-3600, default PPG_DEFAULT_DURATION), timed by the driver
     * @returns {Promise<void>} - resolves when the bracelet accepted the start (or did not reply); rejects if it refused it
     */
    async startPPGStream ({ onPPG, onEnd, durationSec } = {}) {
        const duration = durationSec ?? JStyleV8.PPG_DEFAULT_DURATION
        if (!Number.isInteger(duration) || duration < 1 || duration > 3600) {
            throw new Error('Duration must be an integer between 1 and 3600 seconds')
        }
        this.#ppgPacketCount = 0
        this.#ppgLastPacketId = null
        let lastPacketTime = 0
        let gapWarned = false

        // register the stream handlers before starting, so that no packet is lost
        this.#streamCallbacks[CMDS.ppgData] = (btvalues) => {
            this.#ppgPacketCount++
            const now = Date.now()
            if (gapWarned) console.warn('PPG packets resumed after ' + ((now - lastPacketTime) / 1000).toFixed(1) + ' s without data')
            gapWarned = false
            lastPacketTime = now
            if (this.#ppgPacketCount <= 3) {
                console.log('PPG packet ' + this.#ppgPacketCount + ' (' + btvalues.byteLength + ' bytes): ' + this.#toHex(btvalues))
            }
            if (btvalues.byteLength >= 3) {
                const packetId = btvalues.getUint16(1, false)
                if (this.#ppgLastPacketId !== null && packetId !== ((this.#ppgLastPacketId + 1) & 0xffff)) {
                    console.warn('PPG packet counter jumped from ' + this.#ppgLastPacketId + ' to ' + packetId + ' (lost packets?)')
                }
                this.#ppgLastPacketId = packetId
            }
            if (onPPG) onPPG(this.#parsePPGSamples(btvalues))
        }
        this.#streamCallbacks[CMDS.ppgMode] = (btvalues) => {
            console.log('0x78 packet during PPG: ' + this.#toHex(btvalues))
        }

        const replyPromise = this.#waitForReply(CMDS.ppgMode).catch(() => null)
        try {
            await this.#sendCommand(CMDS.ppgMode, this.#ppgModeDV(1))
        } catch (err) {
            delete this.#replyCallbacks[CMDS.ppgMode]
            this.#clearPPGState()
            throw err || new Error('Could not send the PPG start command')
        }
        const reply = await replyPromise
        if (reply) {
            console.log('PPG start reply: ' + this.#toHex(reply))
            // 78 <status> 01 ...
            const status = reply.byteLength > 1 ? reply.getUint8(1) : 0
            if (status !== 0) {
                this.#clearPPGState()
                await this.#sendCommand(CMDS.ppgMode, this.#ppgModeDV(5)).catch(() => { })
                throw new Error('The bracelet refused the PPG start: ' + (JStyleV8.#PPG_START_STATUS[status] || 'status ' + status))
            }
        } else {
            console.warn('No reply to the PPG start command, waiting for data anyway')
        }

        const start = Date.now()
        // checks the duration and the packet flow once per second
        this.#ppgTimer = setInterval(async () => {
            const elapsed = (Date.now() - start) / 1000
            // packets come once per second: report when they stop
            if (this.#ppgPacketCount > 0 && !gapWarned && Date.now() - lastPacketTime > 3000) {
                gapWarned = true
                console.warn('No PPG packet for 3 s, at ' + elapsed.toFixed(0) + ' s after the start (' + this.#ppgPacketCount + ' packets so far)')
            }
            if (elapsed >= duration) {
                console.log('PPG duration elapsed (' + duration + ' s, ' + this.#ppgPacketCount + ' packets), stopping')
                this.#clearPPGState()
                try {
                    await this.#sendPPGStop()
                } catch (err) {
                    console.warn('Could not send the PPG stop commands', err)
                }
                if (onEnd) onEnd()
            }
        }, 1000)
    }

    /**
     * Stops the live PPG stream (0x78 [3] then 0x78 [5])
     * @returns {Promise<void>} - resolves when the commands are sent
     */
    async stopPPGStream () {
        this.#clearPPGState()
        try {
            await this.#sendPPGStop()
        } catch (err) {
            console.warn('Could not send the PPG stop commands', err)
        }
        console.log('PPG stopped after ' + this.#ppgPacketCount + ' packets')
    }
}
