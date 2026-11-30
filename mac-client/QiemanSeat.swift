import Cocoa
import CoreGraphics

final class QiemanSeatApp: NSObject, NSApplicationDelegate {
    private var statusItem: NSStatusItem!
    private var heartbeatTimer: Timer?
    private var isPaused = false
    private var isSleeping = false
    private var isLocked = false
    private var isReplaced = false
    private var serverReachable = false
    private var focusSeconds: Double = 0
    private var isFocused: Bool { focusSeconds >= 300 }
    private var lastStatusText = "启动中..."

    private let defaults = UserDefaults.standard
    private let kCode = "qieman_device_code_v3"
    private let kSeat = "qieman_student_no_v3"
    private let kGroup = "qieman_group_label_v3"
    private let kName = "qieman_nick_name_v3"
    private let kServer = "qieman_server_url_v3"
    private let kLockOffline = "qieman_lock_offline"
    private let kDeviceId = "qieman_device_id"

    private let defaultServer = "__QIEMAN_API_BASE__"
    private let launchAgentLabel = "com.qieman.seat"
    private let tickInterval: Double = 20.0
    private let activeWindowSec: Double = 45.0

    private var deviceCode: String {
        get { defaults.string(forKey: kCode) ?? "" }
        set { defaults.set(newValue, forKey: kCode) }
    }
    private var seatNo: String {
        get { defaults.string(forKey: kSeat) ?? "" }
        set { defaults.set(newValue, forKey: kSeat) }
    }
    private var nickName: String {
        get { defaults.string(forKey: kName) ?? "" }
        set { defaults.set(newValue, forKey: kName) }
    }
    private var groupLabel: String {
        get { defaults.string(forKey: kGroup) ?? "" }
        set { defaults.set(newValue, forKey: kGroup) }
    }
    private var serverUrl: String {
        get {
            let s = defaults.string(forKey: kServer) ?? ""
            if !s.isEmpty { return s }
            return defaultServer.hasPrefix("http") ? defaultServer : "https://qieman-classroom-presence.loikstyle.workers.dev"
        }
        set { defaults.set(newValue, forKey: kServer) }
    }
    private var lockTriggersOffline: Bool {
        get { defaults.object(forKey: kLockOffline) == nil ? true : defaults.bool(forKey: kLockOffline) }
        set { defaults.set(newValue, forKey: kLockOffline) }
    }
    private var deviceId: String {
        if let id = defaults.string(forKey: kDeviceId), !id.isEmpty { return id }
        let id = "mac-" + UUID().uuidString.prefix(12).lowercased()
        defaults.set(id, forKey: kDeviceId)
        return id
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        updateStatusIcon()
        rebuildMenu()
        registerSystemNotifications()

        if deviceCode.isEmpty {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) {
                self.promptSettings()
            }
        } else {
            sendHeartbeat()
        }

        heartbeatTimer = Timer.scheduledTimer(withTimeInterval: tickInterval, repeats: true) { [weak self] _ in
            self?.tick()
        }
    }

    func applicationWillTerminate(_ notification: Notification) {
        sendOfflineSync(reason: "quit")
    }

    private func registerSystemNotifications() {
        let ws = NSWorkspace.shared.notificationCenter
        ws.addObserver(self, selector: #selector(handleWillSleep), name: NSWorkspace.willSleepNotification, object: nil)
        ws.addObserver(self, selector: #selector(handleDidWake), name: NSWorkspace.didWakeNotification, object: nil)
        ws.addObserver(self, selector: #selector(handleWillPowerOff), name: NSWorkspace.willPowerOffNotification, object: nil)

        let dnc = DistributedNotificationCenter.default()
        dnc.addObserver(self, selector: #selector(handleScreenLocked), name: NSNotification.Name("com.apple.screenIsLocked"), object: nil)
        dnc.addObserver(self, selector: #selector(handleScreenUnlocked), name: NSNotification.Name("com.apple.screenIsUnlocked"), object: nil)
    }

    @objc private func handleWillSleep() {
        isSleeping = true
        focusSeconds = 0
        lastStatusText = "合盖休眠 · 已离座"
        updateStatusIcon()
        sendOfflineSync(reason: "sleep")
    }

    @objc private func handleWillPowerOff() {
        isSleeping = true
        focusSeconds = 0
        sendOfflineSync(reason: "poweroff")
    }

    @objc private func handleDidWake() {
        isSleeping = false
        focusSeconds = 0
        if isReplaced { return }
        lastStatusText = "开盖唤醒 · 重连中"
        updateStatusIcon()
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [weak self] in
            self?.sendHeartbeat()
        }
    }

    @objc private func handleScreenLocked() {
        isLocked = true
        focusSeconds = 0
        if lockTriggersOffline && !isReplaced {
            lastStatusText = "已锁屏 · 暂时离座"
            updateStatusIcon()
            sendOfflineSync(reason: "lock")
        }
    }

    @objc private func handleScreenUnlocked() {
        isLocked = false
        focusSeconds = 0
        if lockTriggersOffline && !isReplaced {
            lastStatusText = "已解锁 · 返回座位"
            updateStatusIcon()
            sendHeartbeat()
        }
    }

    private func currentIdleSeconds() -> Double {
        return CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: CGEventType(rawValue: ~0)!)
    }

    private func tick() {
        if deviceCode.isEmpty || isPaused || isSleeping || isReplaced || (isLocked && lockTriggersOffline) {
            focusSeconds = 0
            return
        }
        if currentIdleSeconds() <= activeWindowSec {
            focusSeconds += tickInterval
        } else {
            focusSeconds = 0
        }
        sendHeartbeat()
    }

    private func sendHeartbeat() {
        guard !deviceCode.isEmpty, !isPaused, !isSleeping, !isReplaced else { return }
        if isLocked && lockTriggersOffline { return }

        let state = isFocused ? "focused" : "online"
        let urlStr = serverUrl.trimmingCharacters(in: CharacterSet(charactersIn: "/ ")) + "/api/mac/heartbeat"
        guard let url = URL(string: urlStr) else { return }

        var req = URLRequest(url: url, timeoutInterval: 4.0)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let payload: [String: Any] = [
            "code": deviceCode,
            "deviceId": deviceId,
            "status": state,
            "focusSeconds": Int(focusSeconds),
            "platform": "mac-arm64"
        ]
        req.httpBody = try? JSONSerialization.data(withJSONObject: payload)

        URLSession.shared.dataTask(with: req) { [weak self] data, resp, err in
            DispatchQueue.main.async {
                guard let self = self else { return }
                if let http = resp as? HTTPURLResponse, err == nil {
                    if http.statusCode == 200 {
                        self.serverReachable = true
                        self.isReplaced = false
                        if let data = data, let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                            if let no = obj["studentNo"] as? String, !no.isEmpty { self.seatNo = no }
                            if let nm = obj["name"] as? String, !nm.isEmpty { self.nickName = nm }
                            if let gp = obj["group"] as? String, !gp.isEmpty { self.groupLabel = gp }
                        }
                        if self.isFocused {
                            let mins = Int(self.focusSeconds / 60)
                            self.lastStatusText = "🔥 专注中 (已持续 \(mins) 分钟)"
                        } else {
                            self.lastStatusText = "在线 · 已入座"
                        }
                    } else if http.statusCode == 409 {
                        self.serverReachable = true
                        self.isReplaced = true
                        self.focusSeconds = 0
                        self.lastStatusText = "已在其他设备登录（点菜单重新激活）"
                    } else if http.statusCode == 401 {
                        self.serverReachable = true
                        self.lastStatusText = "设备码无效，请重新输入"
                    } else {
                        self.serverReachable = false
                        self.lastStatusText = "服务异常 (\(http.statusCode))"
                    }
                } else {
                    self.serverReachable = false
                    self.lastStatusText = "未连上教室云服务"
                }
                self.updateStatusIcon()
                self.rebuildMenu()
            }
        }.resume()
    }

    private func sendOfflineSync(reason: String) {
        guard !deviceCode.isEmpty, !isReplaced else { return }
        let urlStr = serverUrl.trimmingCharacters(in: CharacterSet(charactersIn: "/ ")) + "/api/mac/offline"
        guard let url = URL(string: urlStr) else { return }

        var req = URLRequest(url: url, timeoutInterval: 1.5)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let payload: [String: Any] = [
            "code": deviceCode,
            "deviceId": deviceId,
            "reason": reason
        ]
        req.httpBody = try? JSONSerialization.data(withJSONObject: payload)

        let sem = DispatchSemaphore(value: 0)
        URLSession.shared.dataTask(with: req) { _, _, _ in
            sem.signal()
        }.resume()
        _ = sem.wait(timeout: .now() + 1.5)
    }

    private func activateSync(code: String, server: String) -> (ok: Bool, message: String, studentNo: String, name: String, group: String) {
        let urlStr = server.trimmingCharacters(in: CharacterSet(charactersIn: "/ ")) + "/api/mac/activate"
        guard let url = URL(string: urlStr) else {
            return (false, "服务地址格式不正确", "", "", "")
        }
        var req = URLRequest(url: url, timeoutInterval: 6.0)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let payload: [String: Any] = [
            "code": code,
            "deviceId": deviceId
        ]
        req.httpBody = try? JSONSerialization.data(withJSONObject: payload)

        final class Box {
            var res: (Bool, String, String, String, String) = (false, "连接教室云服务超时，请检查网络", "", "", "")
        }
        let box = Box()
        let sem = DispatchSemaphore(value: 0)
        URLSession.shared.dataTask(with: req) { data, resp, err in
            defer { sem.signal() }
            guard err == nil, let http = resp as? HTTPURLResponse else {
                box.res = (false, "无法连接教室云服务，请检查网络", "", "", "")
                return
            }
            let obj = data.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } ?? [:]
            if http.statusCode == 200, (obj["ok"] as? Bool) == true {
                let no = obj["studentNo"] as? String ?? ""
                let name = obj["name"] as? String ?? ""
                let group = obj["group"] as? String ?? ""
                let replaced = (obj["replaced"] as? Bool) == true
                box.res = (true, replaced ? "已切换为本机上线（旧设备已自动下线）" : "绑定成功，已入座", no, name, group)
            } else if http.statusCode == 401 {
                box.res = (false, "设备码无效，请核对老师发的设备码（如 QM01-XXXX）", "", "", "")
            } else {
                box.res = (false, "激活失败（HTTP \(http.statusCode)）", "", "", "")
            }
        }.resume()
        _ = sem.wait(timeout: .now() + 7.0)
        return box.res
    }

    private func updateStatusIcon() {
        guard let btn = statusItem.button else { return }
        if deviceCode.isEmpty {
            btn.title = "🟠 填设备码"
        } else if isReplaced {
            btn.title = "🟠 已顶掉"
        } else if isPaused || isSleeping || (isLocked && lockTriggersOffline) {
            btn.title = "⚪ \(seatNo)离座"
        } else if !serverReachable {
            btn.title = "🔴 \(seatNo)断连"
        } else if isFocused {
            btn.title = "🔥 \(seatNo)号"
        } else {
            btn.title = "🟢 \(seatNo)号"
        }
    }

    private func rebuildMenu() {
        let menu = NSMenu()
        let title = seatNo.isEmpty
            ? "尚未激活设备码"
            : "学号：\(seatNo)  \(nickName)\(groupLabel.isEmpty ? "" : "（\(groupLabel)）")"
        let headerItem = NSMenuItem(title: title, action: nil, keyEquivalent: "")
        headerItem.isEnabled = false
        menu.addItem(headerItem)

        let statusLine = NSMenuItem(title: "状态：\(lastStatusText)", action: nil, keyEquivalent: "")
        statusLine.isEnabled = false
        menu.addItem(statusLine)

        menu.addItem(.separator())

        let configTitle = isReplaced ? "在本机重新激活..." : "输入 / 更换设备码..."
        let configItem = NSMenuItem(title: configTitle, action: #selector(promptSettings), keyEquivalent: ",")
        configItem.target = self
        menu.addItem(configItem)

        let pauseTitle = isPaused ? "恢复在线入座" : "手动暂时离座"
        let pauseItem = NSMenuItem(title: pauseTitle, action: #selector(togglePause), keyEquivalent: "p")
        pauseItem.target = self
        menu.addItem(pauseItem)

        menu.addItem(.separator())

        let lockItem = NSMenuItem(title: "锁屏时也自动离座", action: #selector(toggleLockOffline), keyEquivalent: "")
        lockItem.target = self
        lockItem.state = lockTriggersOffline ? .on : .off
        menu.addItem(lockItem)

        let loginItem = NSMenuItem(title: "开机自动启动", action: #selector(toggleLaunchAtLogin), keyEquivalent: "")
        loginItem.target = self
        loginItem.state = isLaunchAgentInstalled() ? .on : .off
        menu.addItem(loginItem)

        menu.addItem(.separator())

        let quitItem = NSMenuItem(title: "退出并下线", action: #selector(quitApp), keyEquivalent: "q")
        quitItem.target = self
        menu.addItem(quitItem)

        statusItem.menu = menu
    }

    @objc private func promptSettings() {
        NSApp.activate(ignoringOtherApps: true)
        let alert = NSAlert()
        alert.messageText = "且曼教室 · 输入个人设备码"
        alert.informativeText = "输入老师分配的专属设备码（如 QM01-XXXX）。同一设备码在新电脑输入会自动顶掉旧设备；合盖自动离座，连续操作满 5 分钟亮起认真光环。"
        alert.addButton(withTitle: "激活并上线")
        alert.addButton(withTitle: "取消")

        let container = NSView(frame: NSRect(x: 0, y: 0, width: 300, height: 74))

        let codeLabel = NSTextField(labelWithString: "设备码:")
        codeLabel.frame = NSRect(x: 0, y: 46, width: 70, height: 22)
        let codeField = NSTextField(string: deviceCode)
        codeField.placeholderString = "例如 QM01-XXXX"
        codeField.frame = NSRect(x: 76, y: 44, width: 224, height: 24)

        let srvLabel = NSTextField(labelWithString: "云端服务:")
        srvLabel.frame = NSRect(x: 0, y: 8, width: 70, height: 22)
        let srvField = NSTextField(string: serverUrl)
        srvField.frame = NSRect(x: 76, y: 6, width: 224, height: 24)

        container.addSubview(codeLabel)
        container.addSubview(codeField)
        container.addSubview(srvLabel)
        container.addSubview(srvField)
        alert.accessoryView = container

        let resp = alert.runModal()
        guard resp == .alertFirstButtonReturn else { return }

        let rawCode = codeField.stringValue.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        let srv = srvField.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        let targetSrv = srv.isEmpty ? serverUrl : srv
        if rawCode.isEmpty { return }

        let result = activateSync(code: rawCode, server: targetSrv)
        if !result.ok {
            let errAlert = NSAlert()
            errAlert.alertStyle = .warning
            errAlert.messageText = "激活未成功"
            errAlert.informativeText = result.message
            errAlert.runModal()
            return
        }

        if !deviceCode.isEmpty && deviceCode != rawCode {
            sendOfflineSync(reason: "code-change")
        }
        serverUrl = targetSrv
        deviceCode = rawCode
        seatNo = result.studentNo
        nickName = result.name
        groupLabel = result.group
        isPaused = false
        isReplaced = false
        serverReachable = true
        focusSeconds = 0
        lastStatusText = result.message
        updateStatusIcon()
        rebuildMenu()
    }

    @objc private func togglePause() {
        if isReplaced {
            promptSettings()
            return
        }
        isPaused.toggle()
        focusSeconds = 0
        if isPaused {
            lastStatusText = "已手动离座"
            updateStatusIcon()
            rebuildMenu()
            sendOfflineSync(reason: "manual-pause")
        } else {
            lastStatusText = "重新入座中..."
            updateStatusIcon()
            rebuildMenu()
            sendHeartbeat()
        }
    }

    @objc private func toggleLockOffline() {
        lockTriggersOffline.toggle()
        rebuildMenu()
    }

    private func launchAgentURL() -> URL {
        FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/LaunchAgents/\(launchAgentLabel).plist")
    }

    private func isLaunchAgentInstalled() -> Bool {
        FileManager.default.fileExists(atPath: launchAgentURL().path)
    }

    @objc private func toggleLaunchAtLogin() {
        let plistURL = launchAgentURL()
        if isLaunchAgentInstalled() {
            try? FileManager.default.removeItem(at: plistURL)
        } else if let execPath = Bundle.main.executablePath {
            let dir = plistURL.deletingLastPathComponent()
            try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            let plist: [String: Any] = [
                "Label": launchAgentLabel,
                "ProgramArguments": [execPath],
                "RunAtLoad": true,
                "KeepAlive": false
            ]
            if let data = try? PropertyListSerialization.data(fromPropertyList: plist, format: .xml, options: 0) {
                try? data.write(to: plistURL)
            }
        }
        rebuildMenu()
    }

    @objc private func quitApp() {
        sendOfflineSync(reason: "quit")
        NSApp.terminate(nil)
    }
}

let app = NSApplication.shared
let delegate = QiemanSeatApp()
app.delegate = delegate
app.run()
