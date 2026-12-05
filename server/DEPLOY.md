# Deployment: Zoo Phonics on vanafterdark-rerun

- Server: `vanafterdark-rerun` (Hetzner, 89.167.87.128), next to the VOD rerun, multichat and the giveaway bot.
- Public address: **https://zoo.89-167-87-128.sslip.io/** (HTTPS from the giveaway bot's Caddy).
- Code: `/opt/zoo-phonics` (this repo). Container `zoophonics` (`server/docker-compose.yml`), 128 MB / 0.25 CPU,
  on the `giveaway-bot_default` network so Caddy can reach it, plus `127.0.0.1:8096` on the host for checks.
- Progress (one player, shared by every device): `/opt/zoo-phonics/server/data/progress/progress.json`.
  The copy it replaced is `progress.prev.json`; hourly snapshots (newest 72) are in `progress/history/`.
  To roll back, copy a snapshot over `progress.json` and set its `updatedAt` to the current time in ms
  (otherwise a device with newer progress overwrites it). Owned by uid 1000 (the container's `node` user).
- Answer log: every tap, one JSON object per line, in `/opt/zoo-phonics/server/data/progress/answers/YYYY-MM.jsonl`
  (`t` time on the device, `rx` time received, `g` game, `q` question number in the lesson, `tgt` letter asked,
  `pick` letter tapped, `opts` letters shown, `ok`, `try`, `rt` ms after the question finished, `idles` repeats;
  plus `lesson: start/end` and `tired` events).

## Caddy

`/opt/giveaway-bot/Caddyfile` (and the copy in the giveaway-bot folder on the PC, so bot deploys keep it) has:

```
zoo.89-167-87-128.sslip.io {
	encode gzip
	reverse_proxy zoophonics:8080
}
```

After editing (append, don't replace the file: it's bind-mounted into the container):

```sh
docker exec giveaway-bot-caddy-1 caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
docker exec giveaway-bot-caddy-1 caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile
```

## Update

```sh
# on the PC, in this repo
git archive --format=tar.gz -o zoo.tgz HEAD
scp -i ~/.ssh/id_ed25519_crm zoo.tgz root@89.167.87.128:/tmp/
ssh -i ~/.ssh/id_ed25519_crm root@89.167.87.128 \
  'cd /opt/zoo-phonics && tar xzf /tmp/zoo.tgz && rm /tmp/zoo.tgz && nice -n 10 docker compose -f server/docker-compose.yml up -d --build'
```

Check: `curl -s 127.0.0.1:8096/healthz` on the server, `docker logs --tail 50 zoophonics`.
