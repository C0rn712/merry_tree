# 部署到 Render（不需要自己买服务器）

这份清单适合：**没有服务器、想用托管平台上线一个公网链接**。

你需要准备：

- 一个 GitHub 账号（免费）
- 一个 Render 账号（可用 GitHub 登录）
- 一张可用的银行卡/支付方式（持久磁盘需要付费实例）

> 为什么不建议用 Render 免费实例收悄悄话：免费 Web Service 一段时间没人访问会休眠，而且文件系统是临时的。重新部署或重启后，树、贺卡和主人管理链接都会丢。要长期使用，请选 **Starter + 持久磁盘**。

## 1. 准备要上传的文件

项目根目录需要有这些文件（注意是**仓库根目录**，不是再套一层 `merry-tree/` 文件夹）：

```text
Dockerfile
render.yaml
server.py
public/
README.md
```

如果本地有 `merry-tree-render.zip`，解压后把**里面的内容**全部上传，不要上传 zip 本身。

不要把本地的 `data/store.json` 上传到 GitHub。线上会使用独立的数据盘。

## 2. 上传到 GitHub

最简单的方式（不需要学 Git 命令）：

1. 打开 <https://github.com/new>
2. Repository name 填 `merry-tree`，Public / Private 都可以
3. 点 **Create repository**
4. 在空仓库页面点 **uploading an existing file**
5. 把解压后的所有文件和文件夹拖进去
6. 点 **Commit changes**

提交后检查仓库首页：应该能直接看到 `Dockerfile` 和 `render.yaml`。如果只看到 `merry-tree/` 文件夹，说明多套了一层，Render 会找不到 Dockerfile，需要把里面的文件移到仓库根目录。

## 3. 在 Render 创建服务

### 方式 A：Blueprint（推荐）

1. 打开 <https://dashboard.render.com>
2. 点 **New → Blueprint**
3. 连接 GitHub，并允许 Render 访问 `merry-tree` 仓库
4. 选择仓库，Render 会读取 `render.yaml`
5. 服务信息确认：
   - Runtime：Docker
   - Plan：**Starter**
   - Disk：`/data`，1 GB
   - 环境变量：`XMAS_DATA_DIR=/data`
6. 点 **Apply / Create**
7. 等构建日志跑完，拿到类似 `https://merry-tree-xxxx.onrender.com` 的地址

### 方式 B：手动创建（Blueprint 入口找不到时）

1. **New → Web Service**
2. 连接并选择你的仓库
3. 配置：
   - Language / Runtime：**Docker**
   - Instance Type：**Starter**
   - Health Check Path：`/api/health`
4. 在 **Disks** 里添加：
   - Name：`merry-tree-data`
   - Mount Path：`/data`
   - Size：1 GB
5. 在 **Environment** 添加：
   - `XMAS_DATA_DIR` = `/data`
   - `SEED_DEMO` = `1`
6. 点 **Create Web Service**

Render 会自动设置 `PORT` 环境变量，程序已经会读取它，并把服务监听在 `0.0.0.0`，不需要改代码。

## 4. 部署完成后检查

打开 Render 给你的地址，确认：

- 首页能打开
- 示例树 `/t/MERRY` 能打开
- 能创建一棵自己的树
- 创建后能复制公开链接和主人管理链接
- 手机浏览器打开正常

再到 Render 的 **Logs** 看一眼，没有红色报错即可。

## 5. 绑定自己的域名（可选）

1. Render 服务页 → **Settings → Custom Domains**
2. 添加你的域名，例如 `tree.example.com`
3. 按提示到域名服务商加 CNAME 记录
4. Render 会自动签发 HTTPS 证书

没有域名也可以直接用 `onrender.com` 地址。

## 6. 以后怎么更新

- 修改 GitHub 仓库里的文件并提交，Render 会自动重新部署（`autoDeploy: true`）。
- 只改文案/样式也可以直接在 GitHub 网页编辑后提交。

## 7. 数据备份

线上数据在 Render 磁盘的 `/data/store.json`。

- Render 付费服务可以在 **Shell** 里执行：

```bash
cp /data/store.json /data/store-backup-$(date +%F).json
```

- 也可以从 Render 控制台确认磁盘快照/备份策略（以 Render 当前产品说明为准）。
- 如果重新创建服务但没有挂载原来的磁盘，数据不会自动跟过来。

## 常见问题

### 构建时报 `Dockerfile not found`

仓库根目录没有 `Dockerfile`，通常是上传时多套了一层文件夹。

### 构建成功但打开是 502 / Health check failed

看 Logs。常见原因是服务没有监听 Render 注入的 `PORT`，或者没有绑定 `0.0.0.0`。当前项目已经处理，不要自行改成 `127.0.0.1`。

### 重启后树和贺卡没了

没有挂载持久磁盘，或用了免费实例。确认：
- Plan 是 Starter 或更高
- Disk 的 Mount Path 是 `/data`
- 环境变量 `XMAS_DATA_DIR=/data`

### 免费试玩

如果只是想临时看看效果，可以在 Render 选 Free，并把仓库里 `render.yaml` 的 `disk` 段删掉。但数据会随时丢失，**不要把这个状态发给朋友收真贺卡**。

### 管理链接失效

主人管理链接只对应创建时的那一份数据。如果数据盘被重置，旧管理链接就找不到原来的树。

---

部署完成后，把 Render 的 `https://...onrender.com` 地址发给我，我可以帮你检查页面和功能。
