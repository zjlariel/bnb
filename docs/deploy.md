# 试玩环境部署说明（7.156.130.213）

## 现状

- 访问地址：`http://7.156.130.213:3001/`（HTTP + WebSocket 均对外开放，实测双客户端建房/开局通过）
- 运行方式：宿主机 Docker 容器 `bnb-game`，`--restart unless-stopped`，端口 `3001:3001`
- 代码目录：宿主机 `/opt/bnb-deploy`（含 `node_modules`，以打包产物部署）
- 日志：`docker logs bnb-game`

## 为什么用打包产物

宿主机容器出网受限：`registry.npmjs.org` 直连超时，`npm install` 无法在宿主机完成。因此由工作区安装依赖后打包上传：

```bash
# 工作区内
tar czf /tmp/bnb-deploy.tgz --exclude='bnb/.git' bnb
scp /tmp/bnb-deploy.tgz root@7.156.130.213:/opt/bnb-deploy.tgz

# 宿主机
rm -rf /opt/bnb-deploy && mkdir -p /opt/bnb-deploy
tar xzf /opt/bnb-deploy.tgz -C /opt/bnb-deploy --strip-components=1
docker rm -f bnb-game
docker run -d --name bnb-game --restart unless-stopped \
  -p 3001:3001 -v /opt/bnb-deploy:/app -w /app \
  node:22 sh -c "node server/index.js"
```

## 更新代码

工作区改完代码后重复上面的打包上传命令，再重启容器即可。

## 注意事项

- 端口 3001 需在云安全组放行；宿主机 ufw 未启用、iptables INPUT 为 ACCEPT
- 游戏无鉴权，链接可直接被访问；素材版权归盛趣/Nexon，仅限学习交流，正式对外开放前建议加访问控制
- 宿主机根分区使用率约 91%，注意磁盘空间
