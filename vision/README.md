# 且曼教室：本地优先视觉接入 v2

基线：LoikStyle/dabing-3d-cabin main f5ffb7d091ce317efd82dc1e925ae9e8874dacae。第一期已实现签到、名册、课程、位置批量写入、模拟器、动态角色与冻结状态。本分支不替换 Worker/D1，不增加第二套位置 API 或 WebSocket。旧 work 仓库方案不再是开发基线。

## 运行顺序
1. 先用已有电脑，摄像头固定高位对角斜拍，PoE 接入局域网。摄像头支持 4K 主码流、RTSP、固定镜头/变焦，统一 NTP。两路视频不出局域网，默认不录像。现有 Mac 可测试 MPS，Windows/Linux 可测试 CUDA；没有 GPU 时用 CPU。先跑双路 640/960 输入，观察远端漏检，再提高分辨率或裁剪 ROI。实际算力、解码瓶颈和延迟需测量。
2. 安装：python -m pip install -r vision/requirements.txt。建议 Python 3.11/3.12 虚拟环境。Ultralytics 模型权重需要提前下载到本地，指定 --model 本地文件；核对其许可，生产闭源部署需要单独评估。
3. 用环境变量 CAMERA_A、CAMERA_B 提供 RTSP URL，避免把密码写入 Git。使用两个本地视频文件也可以。运行：
   python vision/local_probe.py --model /path/to/model.pt --device cpu --imgsz 640 --seconds 60
   Mac 尝试 --device mps，NVIDIA 尝试 --device 0。该探针只在本地解码、检测/跟踪，输出匿名统计，默认不写视频、不上传坐标。每路独立 tracker；不代表跨镜头 ReID 已完成。对比 640、960、1280 及主/子码流，记录实际吞吐、处理耗时、帧龄。
4. 现场测量房间边界和所有座位中心；实测 5.51m 对角线与 7 排 × 3 桌的尺寸需重新核对测量范围。每台相机做内参/畸变校正，并用至少 8 个分布良好的地面控制点拟合像素→现有 Three.js 模型 x/z 的 homography；使用独立点校验误差，不以图像框中心作为脚点。后续将物理米制与模型坐标单独记录。座位识别应额外采用上半身 ROI（坐着时脚点常被挡住）。
5. 按 deployment/class-api.md 启动现有本地服务器：node deployment/scripts/serve-class.mjs --seed。绑定并签到至少一名测试学员。仅在本地测试环境运行：
   python vision/publish_demo.py
   先打印计划，不写入。确认是测试课堂，再运行 python vision/publish_demo.py --apply（需 CLASS_TRACKER_KEY 环境变量）。这个发布器只接入已签到的测试角色，坐标来源是模拟，source=sim，不是 AI。
6. 下一阶段：真实脚点标定、两路时间对齐、跨镜头几何候选、会话内外观 ReID、身份锚定。ReID 只使用课堂当次人体外观与轨迹，不做人脸识别；置信度不足/完全遮挡时标记 uncertain、保持最后可信位置，冻结后遵守既有解冻规则。助教保持匿名且不发布。禁止仅凭签到或最近座位把未知人体强制绑定到学号。

## 已有 API 契约
GET /api/class/session/current 返回 session 和已报到 occupants。POST /api/class/position 请求体为 trackerKey、sessionId、updates；每项 studentId、x、z、state、source，支持 trackId、quality。现码最多 80 项，冻结不可自动解冻；匿名/未签到对象拒绝。坐标是场景模型坐标，不是米。前端每 1 秒轮询并已有角色插值。先保持现有频率，变化批量上报 1Hz，避免高频 D1 写入；以实测决定是否扩展。
注意：当前 session/current 对公网返回姓名、学号和位置，且 CORS 允许任意源。正式真实学员试点前必须完成访问控制和最小化展示（仅授权课堂成员/教师），不能把公开 GitHub Pages 等同于授权观看。真实位置、视频、embedding 不进公开仓库；默认只本地运行。模拟器页面也只给授权测试者，生产不应把跟踪密钥交给普通学员。

## 验收
- 第一阶段：本地双路匿名 MOT，可分别统计每路推理 FPS，连续 10 分钟无失控排队；使用真实教室视频测人体检测 precision/recall 和 42 座位可见率，区分采集帧率与推理帧率。
- 第二阶段：座位识别 precision/recall ≥95% 为目标；记录身份正确率及 UNKNOWN 比例，错误匹配次数单独记录。动态 P95 误差目标 ≤0.30m（用实测物理控制点），端到端延迟初期按现有 1Hz 轮询实测，目标 P95 ≤1.5s；若要 500–800ms 再优化实时通道。连续 2 小时实测。上述皆目标而非已达到指标。
- 验证 8–10 人后扩展到满场，覆盖多人交叉、助教占座、离座、长遮挡、网络中断、相机断开。
- 只有本地压测不足时才评估云 L4。两路每路 6–8Mbps 时上行净需求 12–16Mbps，建议稳定上行 25–30Mbps，按每月 60 小时约 324–432GB。必须单独验收传输延迟、丢包、网络安全、告知授权、数据处理地域/留存及访问控制；无批准不传真实视频。Grok Bot 仅负责身份交互及到课链接，不扫描蓝牙/Wi-Fi/室内定位。

当前交付是可运行的本地探针及模拟上报适配器，不是已验证的真实身份关联系统。模型、摄像头、现场算力和真实课堂未实测。
