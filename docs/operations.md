# Run Odin for other people

For a server on your own computer you need none of this. Read it before you give anyone else the address.

## Before you open it up

- Serve it over **HTTPS**. Render does this for you. Elsewhere, put a proxy such as Caddy in front.
- Use a token of 24 characters or more. Odin refuses shorter ones. To see who launched what, give each person their own in `ODIN_USERS`:

  ```dotenv
  ODIN_USERS='{"Ana":"a-long-random-token","Ben":"another-long-random-token"}'
  ```

- Set a **spending cap** with your model provider. Odin limits calls, not dollars.
- Run **one process and one replica**. Running missions live in memory.

Everyone with a token can read, stop and delete every mission. Names show who did what. They do not keep people apart.

## Back up and restore

A backup is safe while Odin is running.

```sh
python store.py backup odin-backup.db
docker compose exec odin python store.py backup /data/odin-backup.db     # in Docker
```

Stop the server before you restore, then start it again.

```sh
python store.py restore odin-backup.db
```

Copy backups to another machine. A backup on the same disk is lost with the disk. In the browser version, use **Settings > Back up**.

## Watch it

| Check | Healthy | Otherwise |
| --- | --- | --- |
| `GET /health` | `200`, with the version | `503` when missions cannot be saved. The disk is full, locked or read-only. |
| The log | Quiet | Each line has a time and a mission ID. Look for `Could not save`, `failed during` and `Wrong access token`. |

Point any uptime monitor at `/health`. While the store is failing, missions keep running and wait in memory. They are saved as soon as it works again.

## Upgrade and roll back

1. Back up.
2. Get the new version: `git pull`, or redeploy on your host.
3. Check `/health` and run the demo mission.

To go back, check out the earlier tag or commit and start again: `git checkout v1.0.0`. On Render, open **Events** and choose **Rollback**. The mission store keeps working in both directions, because Odin has only ever added to it. Restore the backup only if missions look wrong.

## Put the browser version on your own domain

Every project you publish at `yourname.github.io` shares one address, so each of them can read what the others store in the browser. Odin keeps API keys in memory only when it runs there. Saved missions are still readable by your other pages.

A domain of its own removes the problem:

1. At your domain provider, add a `CNAME` record such as `odin.example.com` that points to `yourname.github.io`.
2. In the repository, open **Settings > Pages**, enter the domain and tick **Enforce HTTPS**.

Missions already saved stay at the old address. Move them with **Back up** and **Restore**.
