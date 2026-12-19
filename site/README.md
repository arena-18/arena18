# The Arena 18 website

[arena18.app](https://arena18.app): a single static page for people to find the app and install it. It is `index.html`,
its five recordings of the app in `shots/` (each wide and cut for a phone, with a picture to show before it plays) and
the link preview picture `social.jpg`. It needs no build: host the folder anywhere that serves static files. Opened
straight from the disk its animations may not run; serve the folder instead
(`python3 -m http.server 3040 --directory site`).

## The install addresses

`_redirects` (read by Cloudflare Pages and Netlify) hands `arena18.app/install.sh` and `arena18.app/install.ps1` on to
the installers in this repository, so the line people paste is short and the script they run is the one here. `arena18.app/discord` is handed on to the Discord
invite the same way, so a new invite is one line here and every link to it keeps working.

## The signup boxes

Two boxes post an email address to the email service's forms (Kit), named at the foot of `index.html`: "Send it to my
computer", shown to someone on a phone, sends the install link once; "Keep me posted" is the list for new versions.
The address is all that is sent. Each form sends its own confirmation email.

## The firms board

The firms' links are plain links to their own sites. When an affiliate deal exists, change that firm's link and say so
on the page: the note under the board says today that the page is not affiliated with any firm, which must stay true.

## The screenshot

Taken from the app on simulated prices (the header's badge says so), dark theme, at 1440 × 860 and twice the pixels.
Retake it after a change that shows on screen, and keep it labelled as simulated (the page's footer says so too).
