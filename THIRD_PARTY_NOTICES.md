# Third-party notices

BK (Pi) Player is released under the MIT License (see [LICENSE](LICENSE)). It builds on the open-source components below. Each keeps its own license, and the MIT License of this project does not replace them.

- **qrcode** (MIT), https://github.com/soldair/node-qrcode. The only npm runtime dependency; used to draw QR codes.
- **mpv, FFmpeg and other system packages.** The install script (deploy/install.sh) installs these from the Raspberry Pi OS package repositories. They are not part of this repository and keep their own licenses.
- **yt-dlp** (Unlicense): not included in this repository or in the builds. It is downloaded at run time from its official GitHub releases, https://github.com/yt-dlp/yt-dlp.