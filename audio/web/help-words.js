// The words behind the small ⓘ beside the options of this page (info.js shows them; help-places.js says which ⓘ gets
// which line). One line per option, so an option is explained in one place only:
//   "# Heading"                          a section of Settings (the lines under it belong to it)
//   "**Name as on the page** — what it does."
// The name is how a line is found: help-places.js gives the first words of it. (Text only: never read as HTML.)
window.HELP_WORDS = {

settings: { title: 'Settings', text: `
# Theme
**Midnight, Studio, Serene, Serene Dark** — the colours of the page. Kept in this browser only: every computer, tablet or phone can have its own.

# Start screen
**Start screen** — what the TV shows when the Pi is switched on, and for how long. Meanwhile the Pi gets the internet and sets its date and time, so what follows on the TV is the right one. It is not shown again when a TV is plugged in later.

# Display
**Interface size** — makes everything smaller or larger, 75% to 150%. Auto is 100%. Ctrl + plus, Ctrl + minus and Ctrl + 0 do the same. Kept in this browser only.
**Text size** — Small to Huge. A− and A+ go one step. Kept in this browser only.
**Times shown as** — the 24-hour clock (14:05) or the 12-hour clock with AM / PM (2:05 PM): in the clock, the queue, the Timeline, Coming up and the logs. Kept on the Pi, so every page shows the same.

# Show / hide
**View** — a set of shown and hidden parts under a name, one for each person. “New…” makes one from what is shown now. While a view is chosen, everything you show or hide is kept in it. It changes only what is on this page: the music, the queue and the other settings stay as they are.
**Library panel (left side)** — the folders and the song list.
**Library folders section** — the list of your folders.
**Song list / search results** — the songs under the folders.
**Timeline panel (right side)** — what plays when. A narrow screen has no room for it.
**Library list** — Favourites, Recently played, Most played, YouTube live channels, and the Add all, Rescan and Upload buttons.
**Songs** — the All / Songs / Videos filter, folder names, format tags, song lengths, quick buttons and pre-listen buttons.
**Queue** — the YouTube button, the save / playlists / clear buttons and the ⋯ button.
**Timeline** — its four parts: the button above the queue, the start time on each queue row, the bar of the next hour, and the panel beside the queue.
**Player** — album art and each control of the player.
**Level meters** — how loud the music is, left and right.
**Waveform** — the time bar shows the shape of the song: loud parts are high, quiet parts low.
**Panel divider** — the arrow between the library and the queue.
**Top bar** — the Recorder, Marker and REC buttons, the name of the playing file, the clock, the library button and the theme picker.
**Show everything** — brings every part back.

# Sound output
**Player** — the sound card of the Pi that plays the music: the headphone socket, HDMI, a USB sound card or a Bluetooth speaker.
**Test** — plays a short beep on that sound card.
**Pre-listen — hear a song on a second sound card (headphones) before it plays** — on at first. Off: the pre-listen buttons and the second sound card are put away.
**Pre-listen (headphones)** — the second sound card of the Pi, on which you hear a song before it plays.

# Bluetooth
**Bluetooth** — play to a Bluetooth speaker, or play music from a phone through the Pi’s speakers.

# Playback
**Times around the progress bar** — played and time left (the first choice), with or without the full length.
**Fade-out length** — how long a fade-out takes, 1 to 30 seconds. 3 at first.
**Long songs: play only the first** — off at first. On: a song longer than the second number of minutes plays only its first minutes, then fades out and the next song plays. 1 to 600 minutes. A song’s own choice (right-click › Play only part…) and a folder’s option come first.
**Skip silence at the start and the end of songs** — a song starts at its first sound, and the next one starts when its last sound has ended. Songs in your folders only: not YouTube streams, live streams or video files.
**Remember where I stopped in long tracks (10 min or more)** — a long track goes on from where you stopped it. On at first.
**When the Pi starts, carry on playing if it was playing before** — off at first: after the Pi is switched on, nothing plays until you press Play. On: a song whose set time passed while the Pi was off plays when the Pi starts, too.
**When the queue ends, play on from a default folder (no silence)** — off at first. On: when the last song of the queue is over, songs of the default folder play one after another. Add a song to the queue at any time: it plays after the song that is on.
**Default folder** — the folder those songs come from, with its subfolders: on the Pi, a pendrive or a NAS.
**Its songs play** — at random or by name. No song plays twice until all of them have played.
**In a silence, its music starts and ends softly, in** — how long the music takes to come up at the start of a silence, and to fade out before its end. 5 seconds at first.
**Play its music in the silence before a song with a set time too** — on: when the queue waits for a song with a set time, songs of the default folder play until then. It is on together with the default folder until you choose. One silence can be different: right-click its green row in the queue. A silence under 15 seconds stays silent.

# Extra features
**Stop after each song (cue mode — press Play for the next one)** — the music stops at the end of every song, and Play starts the next one. Off at first.
**Clear the queue list when the last song has finished (Shift + K)** — when the last song of the queue has played, the list is emptied. Off at first.
**Remove each song from the queue after it has played (or when Next skips it)** — the queue holds only what is still to play. Off at first.
**Between songs** — play straight on (the first choice), some seconds of silence, or a smooth fade from one song into the next.
**Even out loudness (quiet and loud recordings play at a similar level)** — so you need not reach for the volume between two songs. Off at first.
**Give the song playing now as text (for OBS and other programs)** — off at first. On: the Pi gives the name of the playing song at an address of its own, and in a file if you choose a folder. The text changes the moment another song starts.
**It says** — the words that are given. {song} is the song’s name, {next} the song after it, {folder} its folder, {start} the time it started.
**When nothing plays** — the words that are given while nothing plays. Empty: no words.
**Also write it into a file** — the file “Now playing.txt” in a folder on the Pi, a pendrive or a NAS, for programs that read a text from a file. “No file” writes none: the addresses go on working.
**Announcement button — lowers the music to** — a button beside the volume, and the key A. Press it before you speak into the microphone: the music goes down softly to 10% to 50% of its volume and keeps playing. Press it again and it comes back up.

# YouTube
**YouTube live channels** — kept by the channel’s live page (youtube.com/@name/live or youtube.com/channel/UC…/live), so they always play what the channel streams live now. Paste the page, type a name if you like, and press Add.
**Save folder on the Pi** — where downloads go. “Choose folder…” takes a folder on the Pi, a pendrive or a NAS.
**Also on the NAS** — No, Copy to a NAS folder (also kept on the Pi), or Move to a NAS folder (not kept on the Pi).
**NAS folder** — the folder on a NAS share the downloads are copied or moved to.
**Choose NAS folder…** — a folder on a NAS share.
**Copy the songs already saved** — does the same for the songs that are already in the save folder.
**Download quality** — MP3 128 to 320 kbps, or the original sound (M4A, no conversion). MP3 192 at first.
**Add the save folder to the library** — the downloads show in the Library. On at first.
**Update now** — gets the newest YouTube tool (yt-dlp).
**Update automatically** — the Pi looks for a newer YouTube tool every day.

# Scheduler
**Scheduler on — schedules play at their times** — off: no schedule plays, and no recording schedule records.
**Warn me when a schedule I save overlaps another one** — a question when a schedule you save plays at a time another one plays. You can still save it. Off at first.
**Add a new schedule** — opens a new schedule.
**Open the Scheduler** — shows the list of schedules. The yellow clock above the queue opens it too.
**Scheduled songs on the Pi** — songs chosen from the NAS or a pendrive are copied to this folder when a schedule is saved, so they play at their time even when the NAS is off or the pendrive is out.

# Recording
**Record from** — a microphone, a line input or a mixer plugged into a second USB sound card: never the sound card the player plays on. Refresh looks for sound inputs again.
**Format** — MP3 (small files, plays everywhere), WAV (nothing lost, large files) or FLAC (nothing lost, about half of WAV).
**MP3 quality** — 64 to 320 kbps; 192 is recommended. Only for MP3.
**Mono — one channel** — enough for a talk. WAV and FLAC files are half the size.
**Ask before “Stop and save” ends a recording** — a question first, so a recording is not ended by a slip.
**Also keep the markers as a list beside the recording** — a .csv file: Excel opens it, Adobe Audition imports it.
**New file** — one file for the whole recording, or a new one every 15 or 30 minutes, every hour, or every 2 or 4 hours, by the clock. Nothing is lost between two files.
**Warn when no sound comes in** — after 30 seconds to 5 minutes, or never. It goes on recording, and says that it hears nothing.
**File name starts with** — up to 60 letters. The date and the time the recording started follow it.
**Recordings are saved in this folder on the Pi** — “Choose folder…” takes a folder on the Pi, a pendrive or a NAS.
**Recorders with settings of their own** — Recorder 1 is always there. Tick Recorder 2 and Recorder 3 when you need them. Each has its own sound input, format, folder, name and times.

# Phone, tablet and Companion
**Type my own key** — 4 to 20 letters or numbers.
**New random key** — makes a random key. Links and QR codes with the old key stop working.

# Storage
**Local save paths** — where each mode saves new files. Files that are there already stay in their folders.
**Library folders** — the folders the Library shows. “Add a folder…” adds one, “Rescan all” reads them again.
**Pendrives** — the pendrives plugged into the Pi.
**NAS** — the network drives the Pi is connected to, and the form that adds one.
**Add a new pendrive to the Library by itself, without asking** — off: when a pendrive with songs is plugged in, a bar above the Library asks — Add to Library, Always add or Not now.
**Address** — the name or the IP address of the NAS, for example 192.168.1.10. “Find on network” looks for NAS drives and computers that share folders.
**Type** — SMB for Windows shares and most NAS drives, NFS for Linux and NAS NFS exports.
**Share** — the shared folder on the NAS, for example Music. “List shares” asks the NAS which shares it has.
**Guest (no user name or password)** — for a share that asks for neither.
**Name** — how it is shown in the library. It may be left empty.
**Add it to the library** — the NAS becomes one of the library’s folders.

# Network (the Pi's address)
**Fixed address** — the Pi keeps the same address, so links, phones and Companion buttons keep working.
**Automatic** — the router gives the address, and it can change.
**Phone hotspot** — the Pi’s own Wi-Fi network: a phone joins it and opens the player, no router needed.

# Backup (to the NAS)
**Backup** — everything is kept on the Pi’s SD card, and SD cards can fail. Keep copies on the NAS: the player’s settings and schedules every day, and the whole SD card now and then.

# Operator lock
**PIN (4 to 8 digits)** — type it, then type it again.
**Turn the lock on** — Settings and the Scheduler, and skipping a schedule in “Coming up”, then ask for the PIN — on every computer, tablet and phone that opens this player. Playing, the queue, the library and the volume stay free.
**Turn the lock off** — removes the lock.

# This Pi
**Check the time** — reads the Pi’s date, time and internet time status again.
**Sync time now** — sets the Pi’s clock from internet time now.
**Set the time from this device** — shown when there is no internet: sets the Pi’s clock to the time of this computer or phone.
**Check for updates** — looks for a new version of the player.
**Install update** — shown when a new version is there.
**Update automatically** — the Pi updates the player by itself: after it starts, then every day.
**Restart player** — starts the player program again. The Pi keeps running.
**Reboot** — starts the whole Pi again.
**Shut down** — turns the Pi off.

# Help
**Help** — topics that explain the player, part by part. Click a title to open it. While you look for a setting, “Look in Help” opens the topics with the same words.

# Keyboard shortcuts
**Keyboard shortcuts** — only a list of the keys. There is nothing to set.
` },

folder: { title: 'Folder options', text: `
**Use the default options (Settings › Folders in the queue)** — ticked until the folder has options of its own. Untick it to change them.
**Each time** — how much plays when the folder’s turn comes: all songs, a number of songs, or so many minutes of songs. 4 songs at first.
**Each song** — plays to its end (the first choice), or at most some minutes.
**Order** — at random (the first choice), or by name (1, 2, 3…).
**Songs already played** — not again until every song has played (the first choice), or any song, chosen afresh each time.
**Songs added to the folder later** — join in with the others (the first choice), or play first.
**When every song has played** — start a new round (the first choice), or pass the folder over.
**After the folder’s songs** — go on with the queue (the first choice), play this folder again, or stop.
**With its subfolders** — the songs in the folders inside it count too. On at first.
` },

schedEdit: { title: 'Edit schedule', text: `
**Name** — the name it has in the Scheduler’s list.
**Songs** — they play one after another.
**Search the library to add songs…** — find songs and add them.
**Add a playlist…** — adds every song of a saved playlist.
**Add a YouTube live channel…** — a channel from Settings › YouTube: what it streams live at the scheduled time.
**Add the playing song** — adds the song that is playing now.
**Add file from this computer…** — song files on this computer: they are uploaded to the Pi.
**Add file from the Pi / NAS…** — song files on the Pi, a pendrive or the NAS.
**Add** — adds the YouTube link you pasted: a video, or a channel’s live page (…/live).
**Starts at** — the songs start at this time.
**Ends at** — the songs finish at this time: the start is worked out from their length.
**until** — optional, with Starts at: the scheduled songs stop at that time. A YouTube live needs it, because a live stream never ends by itself.
**Add this time** — adds the time to the list.
**Every day, Today only, A date, Selected days** — the days it plays on.
**Sound card** — on the player’s card the music gives way to the schedule. On another card the scheduled songs play alongside the music.
**Volume** — how loud the scheduled songs play, 0 to 100.
**When its time comes** — start at the time: the playing song fades out. Or wait until the playing song has ended, however long it is, or some minutes at most. When nothing is playing, the songs start at the time.
**Before its time, fade the playing song out** — the playing song starts to fade out 1 to 300 seconds before the time, so the scheduled songs start exactly at the time.
**After the scheduled songs** — go back to the interrupted song, play the next song in the queue, or stop.
**This schedule is on** — untick it to keep the schedule without playing it.
` },

recSchedEdit: { title: 'Edit recording schedule', text: `
**Name** — the name it has in the Scheduler’s list. What it records from, the format and the folder are in Settings › Recording.
**Automatic, with date and time** — the usual name of a recording (Settings › Recording), with the date and the time.
**My own name, with date and time** — a name you type here, with the date and the time.
**Starts with** — that name, up to 60 letters.
**Start** — the time the recording begins.
**Stop after** — a number of minutes, 1 to 1440.
**Stop at** — a time of the clock: the recording stops and is saved then.
**I stop it myself** — it records until you press Stop and save.
**Add this time** — adds it to the list. Add as many times as you need.
**Every day, Today only, A date, Selected days** — the days it records on.
**This recording schedule is on** — untick it to keep it without recording.
` },

rackEdit: { title: 'One recorder', text: `
**Name** — shown in the list, and the start of the file’s name. The date and the time follow it.
**Record from** — a sound input of one of the Pi’s other sound cards: the card the player plays on is left out. One input goes to one recorder at a time. Refresh looks for sound inputs again.
**The bar** — moves when sound comes in, so you see that the right input is chosen.
**Volume** — 100% is the sound as it comes. Double-click: back to 100%.
**Format and Quality** — MP3 is small. WAV and FLAC lose nothing and are larger.
**Mono** — one channel: enough for a talk.
**New file** — cuts a long recording into parts, by the clock.
**Saved in** — the folder of this recorder: on the Pi, a pendrive or a NAS.
**Record by itself at these times** — each row is one recording, from – to. With “to” left empty it records until you press Stop.
**Every day / Chosen days / One date** — the days the times count for. They use the Pi’s clock, and do not follow “Scheduler on”.
**Warn when no sound comes in** — it goes on recording, but tells you.
` },

timing: { title: 'Song timing', text: `
**The first** — how much of the song plays, in minutes and seconds. It plays that much, then fades out.
**Play for** — for a folder: for a length of time, or until a time of day.
**Go on** — the next song follows.
**Stop after it** — the music stops. Press Play for the next song.
**Wait, then go on** — silence, then the next song.
**For a length of time** — the wait, in minutes and seconds.
**Until a time of day** — the wait ends at that time, whatever the moment the song ended. If the song ends after that time, there is no wait.
**Until the next song’s set time** — until the time the next song is set to play at (right-click a song › Play at a specific time…).
` },

stopAt: { title: 'Stop the music at a time', text: `
**Stop at** — the time of day the music stops at.
**Silent at the time** — the fade-out starts before the time: at the time itself nothing plays any more.
**The fade-out starts at the time** — the music plays until the time, then fades out.
**Fade out over** — how long the fade-out takes, 1 to 300 seconds.
**The next time only** — the music stops once.
**Every day** — the music stops at that time every day, until you take the time out.
` },

at: { title: 'Play or end at a specific time', text: `
**Play it at** — the time of day it plays at. The buttons under the time fill it in for you: in 5 minutes to in 1 hour.
**End it at** — the song finishes at this time: the start is worked out from its length.
**Fill with songs** — the songs below it in the queue play after it; when the songs above it are over, it is silent until its time. This button, in the green row above it, ends the silence: the songs below it play until its time, then it cuts in.
**Music…** — in the same row: music from the default folder, or from another folder, plays in the silence. It fades out so the song starts at its time.
` },

playlists: { title: 'Playlists', text: `
**Save current queue** — type a name and press Save: the queue is kept as a playlist in your playlists folder.
**Save queue to a file…** — downloads the queue as an .m3u8 file to this computer.
**Open playlist file…** — opens an .m3u or .m3u8 playlist file from this computer. Its songs must be on the Pi.
**Choose folder…** — keeps playlists as .m3u8 files in a folder on the Pi, a pendrive or a NAS.
**Use app folder** — keeps playlists inside the app again. Shown only after you chose a folder.
**Load** — replaces the queue with this playlist.
**Append** — adds it to the end of the queue.
**The arrow** — downloads the playlist as an .m3u8 file to this computer.
**Delete playlist** — the bin: removes the saved playlist.
` },

print: { title: 'Print a log', text: `
**Log** — Everything played (every song the Pi played) or the Schedule log (what each schedule did).
**Days** — today, yesterday, this week, this month, last month, or the days you choose with “From – to…”. The days are the Pi’s days.
**Name at the top** — for example your centre or station. A logo can stand at the top too.
**Only the songs that played** — without the notes and the songs that were not played.
**Each song’s total at the end** — a list at the end with the total of each song.
` },

};
