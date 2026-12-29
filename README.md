# HEEZUS Archive Downloader

Mornye `download_provider` extension for open-access and public-domain audio hosted on the Internet Archive (`archive.org`).

## Features
- Searches Internet Archive `mediatype:audio` for verified title/artist matches.
- Resolves real `.flac`, `.wav`, `.mp3`, `.m4a`, or `.ogg` files via `archive.org/metadata/<id>`.
- Uses Mornye's native `file.download(...)` with resume support.
- Does not bypass DRM or access-restricted streaming services.

## Installation in Mornye
Add this repository in **Mornye → Extensions**:
`https://github.com/harshydv1614115/heezus-downloader`
