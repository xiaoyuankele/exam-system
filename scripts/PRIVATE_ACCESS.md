# 在两台电脑和手机上使用同一份备考记录

一台 Mac 运行应用、读写 SQLite 和课程文件。其他设备只需打开网页。每次换设备前先确认笔记已保存、作答已提交或草稿已同步，再在另一台设备刷新。浏览器中尚未提交的手稿仍留在原设备。不要同时用网盘同步运行中的数据库。

## 只用这台 Mac

从仓库根目录操作，先完成[本地体验](../README.md#本地体验)中的依赖与构建。先查看当前状态。

```sh
backend/.venv/bin/python scripts/study_service.py status
```

安装前保存工作、结束正在进行的模考与临时传图。若已经手动启动，先在对应终端按 Ctrl+C 停止。首次使用先保存一个独立备份，再启用登录服务。

```sh
backend/.venv/bin/python scripts/study_backup.py
backend/.venv/bin/python scripts/study_service.py install
```

以后登录 Mac，直接打开[今日任务](http://127.0.0.1:5173/)。仅当前用户登录期间运行，主机休眠、关机或注销时，其他设备也会暂时离线。异常退出后由 [macOS 的 launchd](https://developer.apple.com/library/archive/documentation/MacOSX/Conceptual/BPSystemStartup/Chapters/CreatingLaunchdJobs.html) 重新拉起。更新代码和前端构建后，在没有未完成作答或文件写入时重启。

```sh
backend/.venv/bin/python scripts/study_service.py restart
```

| 场景 | 处理 |
| --- | --- |
| 端口被占用 | 安装程序不会替你结束其他进程。确认 5173 上的原实例已正常停止再安装。 |
| 登录服务未就绪 | 先运行 status，按输出检查本机日志及“系统设置 → 通用 → 登录项与扩展”。项目若在“文稿”，由本人决定是否允许 Python 读取该目录。不要为了启动而向陌生程序授权完全磁盘访问。 |
| 需要继续学习 | 确认自启未启用且端口空闲，再按[手动启动](../README.md#本地体验)运行。 |
| 终端里设置过模型变量 | 登录项使用独立环境。不会把当前终端的 API 密钥、演示开关或自定义数据库路径写入配置。当前方案使用项目默认数据库。 |

### 可选 · 从标准应用目录启动

若 macOS 不允许登录进程读取“文稿”中的项目，可以在本人同意迁移时把运行包与学习数据放到 `~/Library/Application Support/io.github.xiaoyuankele.exam-system/study/`。以下操作会移动个人库、课程原件和学习归档。日常开发与手动启动仍通过原来的路径访问同一份数据。操作前先结束计时、模考和文件传输，关闭私有入口、卸载登录项，停止手动服务，并确认没有其他进程正在使用数据库。应预留运行包、本地模型副本和备份所需的空间。

首次选择迁移时，从项目根目录运行下面的命令。部署程序先校验备份，目标目录已有其他项目或数据时拒绝覆盖。成功后两个目录间用链接指向唯一一份库。遇到丢失链接或库文件时，先检查状态和最近的备份，勿自行新建空数据库。

```sh
backend/.venv/bin/python scripts/study_runtime.py deploy --move-data
backend/.venv/bin/python scripts/study_service.py install
backend/.venv/bin/python scripts/study_service.py status
```

以后更新这个独立运行包时，完成依赖和前端构建，按上述要求停止服务，执行 `backend/.venv/bin/python scripts/study_runtime.py deploy` 后重新安装登录项。应用目录下的旧程序保留在独立的 `previous-*` 目录，定时备份保存在 `study/aux/backups/daily/`。旧目录中的链接仍可能指向当前库，不要运行旧程序或把它当作数据备份。首次部署复制已安装的可选模型目录，之后同名模型目录保留，新增模型文件需要单独核对。

如需将同一份数据退回项目，先停止服务并卸载登录项，然后执行 `backend/.venv/bin/python scripts/study_runtime.py return --move-data`。这一步也会先生成备份。退回后再使用手动启动命令。开发目录和部署目录须在同一文件系统中。

### 每日备份

登录后和每天 21:30 检查并保存，位于 `.local-data/backups/daily/`。校验数据库、课程原件和学习归档。内容不变且已校验的最近副本完好时复用。旧副本不会自动删除，磁盘空间不足时中止本次新增。status 会显示最近副本、退出状态与日志路径。可随时手动触发并单独校验某份副本。

```sh
backend/.venv/bin/python scripts/study_service.py backup
backend/.venv/bin/python scripts/study_backup.py --verify .local-data/backups/daily/替换成副本目录名
```

[按原流程恢复到副本](../README.md#个人数据和备份)，核实后再考虑切换。回收站的永久删除不会清除历史备份。主机与同盘备份可能同时损坏，请定期将校验过的副本保存到可信的独立介质。

## 只在需要时打开私有入口

先确认本机常驻服务正常。使用带 Argon2id 的 [Caddy 官方版本](https://caddyserver.com/docs/install)（本轮验证使用 2.11.9）。脚本从 PATH 查找 Caddy，也可在设置命令后追加 `--caddy /绝对路径/caddy`。只在本机终端交互输入专用口令，建议由密码管理器生成。用户名为 `study`，请只在自己的设备上输入。授权后可读写整套个人资料。

- 没有全局 Caddy 时，可使用主机上已备好的离线副本。仅支持本轮校验的 [macOS Apple 芯片 2.11.9 发行包](https://github.com/caddyserver/caddy/releases/tag/v2.11.9)。若本机存在 `.local-data/tools/caddy-2.11.9-macos-arm64/caddy` 及同目录的 LICENSE，设置私有入口时会核对程序 SHA-256 并将它们复制到用户应用目录。第三方二进制不进入仓库。其他主机可按上面的官方说明自行安装。
- 保持日常服务只监听 `127.0.0.1:5173`。不要把此端口直接转发给局域网、路由器或公网。不要开启 Funnel。
- 只选以下一种模式。配置与启动分开，设置完成后仍需执行 start。私有入口独立于页面上的临时手机上传码。
- 访问设置、口令摘要和局域网证书保存在当前用户的 `~/Library/Application Support/io.github.xiaoyuankele.exam-system/access/`。不要把该目录加入仓库或发给别人。
- 远程浏览器可直接上传本机图片。开启临时传图端口与讲义提题请回到主机。在非本人设备上不要保存口令。

### 方案一 · Tailscale 私网

主机、另一台电脑或手机先登录本人的私网，确认允许访问、已启用 HTTPS 且未共用机器身份。先用 `tailscale serve status` 确认 9443 空闲。将示例域名与邮箱替换为本机的完整域名和本人的登录名称。

```sh
backend/.venv/bin/python scripts/study_access.py tailnet study.example.ts.net --login owner@example.org
backend/.venv/bin/python scripts/study_access.py start
tailscale serve --https=9443 http://127.0.0.1:9583
```

在授权设备上打开 `https://study.example.ts.net:9443/`，实际地址以 Serve 给出的网址为准。此模式校验 [Serve 转交的用户身份](https://tailscale.com/docs/features/tailscale-serve)及单独的[访问口令](https://caddyserver.com/docs/caddyfile/directives/basic_auth)。没有身份头的设备不能使用。试用结束按 Ctrl+C 关闭前台 Serve。

确认网址、身份和访问范围均符合预期后，如需长期运行，可以改用 [Serve 的后台模式](https://tailscale.com/docs/reference/tailscale-cli/serve)。

```sh
tailscale serve --bg --https=9443 http://127.0.0.1:9583
```

停用前请先核对状态，只关闭本系统这一条映射。其他 Serve 项保持不动。

```sh
tailscale serve status
tailscale serve --https=9443 http://127.0.0.1:9583 off
```

### 方案二 · 同一个可信的局域网

给主机与客户端保留固定私网 IPv4 地址。下面以主机 192.168.1.20、另一台电脑 192.168.1.31、手机 192.168.1.32 为例，按实际地址替换。不能指定整个网段。

```sh
backend/.venv/bin/python scripts/study_access.py lan 192.168.1.20 --client 192.168.1.31 --client 192.168.1.32
backend/.venv/bin/python scripts/study_access.py start
```

[本地 HTTPS](https://caddyserver.com/docs/automatic-https#local-https) 使用这一实例的专用签发机构。脚本关闭自动安装信任。仅将输出目录下的 `root.crt` 通过本人可信渠道传给授权设备，核对来源与指纹后，由本人决定是否信任。信任根证书会扩大设备的信任范围，须妥善保管主机，不要传递任何私钥、口令摘要或整个目录。不同意安装信任时可选私网方案。浏览器报告证书异常时停止访问，勿绕过警告。

在授权设备访问 `https://192.168.1.20:9443/`。更换网络、主机或设备 IP 后应先关闭入口并重新配置。停止使用后在客户端移除专用信任。

## 验证与停用

1. 另一台设备访问时应先要求认证，未授权设备无法打开笔记或原件。
2. 在电脑甲保存一条笔记，在电脑乙刷新查回。同一条记录被另一端保存后，旧版本提交应提示冲突。先保留草稿再按新版核对。
3. 在乙完成练习和交卷，回到甲刷新成绩。计时器也应展示同一状态。
4. 停用时先关本系统对应的 Serve，再关私有入口。仅在不再需要本机登录自启和定期备份时执行最后一行。停用不会删除成绩、原件、账户设置或已有备份。

```sh
backend/.venv/bin/python scripts/study_access.py status
backend/.venv/bin/python scripts/study_access.py stop
backend/.venv/bin/python scripts/study_service.py uninstall
```

## 维护时的隔离验证

以下命令使用临时数据与回环端口。前两项可以在没有真实客户端的情况下检查本机服务和 HTTPS 代理。它们不会验证实际账号登录、家庭路由、手机信任或是否处于唤醒状态。

```sh
backend/.venv/bin/python scripts/verify_service.py --caddy /绝对路径/caddy --runtime
backend/.venv/bin/python scripts/verify_access.py --caddy /绝对路径/caddy
backend/.venv/bin/python -m unittest discover -s scripts
```
