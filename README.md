<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/wordmark-dark.svg" />
    <img src="docs/assets/wordmark-light.svg" alt="spool" height="72" />
  </picture>
</p>

<p align="center">Usenet in a browser tab.</p>

<p align="center">
  <a href="https://github.com/mrghxst/spool/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/mrghxst/spool/actions/workflows/ci.yml/badge.svg" /></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-black" /></a>
  <a href="https://github.com/mrghxst/spool/pkgs/container/spool-relay"><img alt="Relay image size" src="https://ghcr-badge.egpl.dev/mrghxst/spool-relay/size" /></a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/hero-dark.png" />
    <img src="docs/assets/hero-light.png" alt="A download in progress: speed, time left, and a grid with one square per article, some from a backup provider." width="880" />
  </picture>
</p>

Spool is a Usenet client that runs in a web page. Add your provider, drop in
an `.nzb`, pick a folder, and it downloads, repairs and unpacks the files into
it. Videos that aren't packed in an archive can also play right away, without
downloading them first.

**[Open Spool](https://spool.itsanon.com)** · [Documentation](https://mrghxst.github.io/spool/)

## How it works

Web pages can't open TCP connections, so Spool needs a small relay that passes
WebSocket traffic on to your provider. The TLS session starts in your browser
and ends at the provider. The relay sees encrypted bytes and can't read your
password or your files. yEnc decoding, PAR2 repair, extraction and video
playback all happen in the tab.

```mermaid
flowchart LR
  subgraph Tab["Browser tab"]
    A["Spool<br/>TLS, NNTP, yEnc, PAR2<br/>(Rust → WebAssembly)"]
  end
  A -- "encrypted bytes over wss://" --> R["spool-relay"]
  R -- "TCP" --> U["Your Usenet provider"]
  A -- "finished files" --> D[("Your download folder")]
```

More in [docs/architecture.md](docs/architecture.md) and the relay
[protocol](docs/protocol.md).

## Privacy

| Party | Sees | Never sees | Keeps |
| --- | --- | --- | --- |
| Static host (Cloudflare) | Your IP and the app files you load | Anything you do in the app | Its standard request logs, which Spool doesn't control |
| Relay | Your IP, the provider's hostname, byte counts while connected | Usernames, passwords, message-ids, file names, content | Nothing: no logs, no disk, in-memory counters only |
| Usenet provider | The relay's IP, your account, what you download | Your IP | What any newsreader would leave |
| Your browser | Everything | | Providers and settings, only with "Remember on this device" on |

Details in [docs/privacy.md](docs/privacy.md).

## Features

- Plays MP4, M4V, WebM and MKV files straight from the NZB. The player seeks,
  switches between the videos in the NZB, and lets you pick the audio track
  and text subtitles.
- Uses several providers in order of priority. If one is missing an article,
  the next one is asked. Backup providers connect only when they're needed.
- Checks and repairs downloads with PAR2, fetching only as many recovery files
  as the repair takes. Obfuscated file names are restored too.
- Extracts RAR (including multi-volume), 7z (including `.7z.001`) and zip, then
  deletes the archive parts.
- Writes into a folder you choose in Chromium browsers. Each article goes
  straight to its place on disk, so large files don't fill up memory.
- Shows every article as a square in a grid: done, from a backup, missing or
  repaired.
- Has light and dark themes, works with a keyboard and fits on a phone.
- Can be installed as an app that opens `.nzb` files.
- Has no accounts or analytics and makes no third-party requests. On a shared
  computer, turn off "Remember on this device".

## Run your own relay

A relay on your own computer is the fastest option, because downloads then go
straight from your provider to you.

**Windows or macOS:** download `spool-relay-windows-amd64.exe` (or
`spool-relay-macos-arm64` / `-amd64`) from the
[releases page](https://github.com/mrghxst/spool/releases/latest) and run it.
It listens on this computer only and allows any provider. Then set the relay
in Spool to `ws://localhost:8080`. The binaries aren't code-signed, so Windows
SmartScreen asks first (**More info → Run anyway**); on macOS, right-click it
and choose **Open**.

**Docker:**

```sh
docker run -d --name spool-relay --restart unless-stopped -p 8080:8080 ghcr.io/mrghxst/spool-relay
```

Then open Settings in Spool and set the relay to `ws://localhost:8080`.
An https page may connect to `ws://localhost` but not to `ws://` on another
machine, so a relay on a home server or NAS needs HTTPS in front of it
([how to set that up](docs/self-hosting.md#on-a-home-server-or-nas)).

To serve it to others with HTTPS, use Docker Compose with Caddy:

```yaml
services:
  relay:
    image: ghcr.io/mrghxst/spool-relay:latest
    restart: unless-stopped
    environment:
      SPOOL_TRUST_PROXY: "1"
  caddy:
    image: caddy:2-alpine
    restart: unless-stopped
    ports: ["80:80", "443:443"]
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - caddy_data:/data
volumes:
  caddy_data:
```

```
# Caddyfile. Caddy keeps no access logs unless you add a `log` directive.
relay.example.com {
	reverse_proxy relay:8080
}
```

The VPS guide, with DNS and all options, is in
[docs/self-hosting.md](docs/self-hosting.md). Binaries for Windows, macOS and
Linux are on the [releases page](https://github.com/mrghxst/spool/releases).

## Host the app yourself

The app is static files. [spool.itsanon.com](https://spool.itsanon.com) runs
on Cloudflare Workers, built from this repo. To do the same, connect the repo
in Workers Builds with build command `pnpm run build` and deploy command
`npx wrangler deploy`; the build fetches
the Rust toolchain on Cloudflare's builder (about a minute) and
[wrangler.jsonc](wrangler.jsonc) serves `apps/web/dist`. Any other static host
works with the contents of `apps/web/dist` after `pnpm build`.

## Browser support

| Browser | Downloads | Video |
| --- | --- | --- |
| Chrome, Edge, Brave, Opera, Arc | Written into the folder you choose | MP4, WebM and MKV |
| Firefox, Safari | Kept in browser storage until you click **Save files** | MP4 and WebM. MKV may not play |

You need a browser from 2023 or later (WebAssembly SIMD, module workers, the
origin private file system).

Spool doesn't convert video, so a file plays only if your browser has the
codecs. Most browsers can't decode Dolby or DTS sound, for example. The player
tells you when that's the problem, and you can still download the file.

There's more in the [guide](https://mrghxst.github.io/spool/guide) and the
[FAQ](https://mrghxst.github.io/spool/faq).

## Development

You need Rust (with the `wasm32-unknown-unknown` target), `wasm-bindgen-cli`
0.2.129, binaryen (`wasm-opt`), clang, Node 22 and pnpm.

```sh
pnpm install
pnpm build:wasm        # the Rust engine → apps/web/src/lib/engine/pkg
pnpm dev               # the app on http://localhost:5173
pnpm --filter @spool/docs dev  # the documentation site
cargo test --workspace # engine, relay and mock server tests
pnpm test              # web unit tests
pnpm e2e               # Playwright against mock-nntp and the relay (needs par2, 7z, ffmpeg)
```

`bash e2e/run.sh --serve` starts the mock providers, a relay and a test build
for manual testing. `--perf` runs the throughput benchmark and `--screens`
captures every screen in both themes.

| Path | What |
| --- | --- |
| `apps/web` | The Svelte app and its workers |
| `crates/engine` | Sans-IO Rust: TLS, NNTP, yEnc, NZB, PAR2 |
| `crates/relay` | spool-relay |
| `tools/mock-nntp` | TLS NNTP server and NZB generator for tests |
| `tools/archive-wasm` | The libarchive shim built by `scripts/build-libarchive.sh` |
| `e2e` | Playwright tests |
| `deploy` | Compose file and Caddyfile for a VPS relay |
| `docs` | The documentation site (VitePress): guide, self-hosting, privacy, protocol, architecture, decisions |

See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE). The bundled libarchive, liblzma, zlib and bzip2 are under their
own permissive licenses ([list](apps/web/src/lib/archive/vendor/LICENSES.md)),
the Geist fonts under the SIL Open Font License, and the player's icons are from
[Lucide](https://lucide.dev) (ISC).

Spool is an NNTP client. You are responsible for what you download and for
following your provider's terms.
