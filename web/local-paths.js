(() => {
  const section = document.getElementById('localPaths');
  if (!section) return;
  const fields = section.querySelector('.path-fields');
  const status = section.querySelector('.path-status');
  const save = section.querySelector('.path-save');
  const labels = {
    audio: 'Audio player', video: 'Video player', pictures: 'TV images', loops: 'Video loops',
    slides: 'Slideshow images', music: 'Slideshow music', scheduled: 'Scheduled audio',
    audioDownloads: 'YouTube audio downloads', videoDownloads: 'YouTube video downloads',
  };
  async function request(name, body) {
    const response = await fetch('/api/q/' + name, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Key': KEY },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw Error('Could not connect. Open the player with its current remote key.');
    const result = await response.json();
    if (!result.ok) throw Error(result.error || 'Could not save paths.');
    return result;
  }
  window.playerUploadStart = async (mode, previous) => {
    try {
      const r = await request('localPaths', {});
      return r.configured[mode] ? r.paths[mode] : previous || r.paths[mode];
    } catch { return previous; }
  };
  let original = {};
  function edits() {
    return Object.fromEntries([...fields.querySelectorAll('input')]
      .filter(input => input.value.trim() !== original[input.name])
      .map(input => [input.name, input.value.trim()]));
  }
  section.closest('.set-sec').querySelector('.set-sec-head').addEventListener('click', async () => {
    if (Object.keys(edits()).length) return;
    try {
      status.textContent = 'Loading paths…';
      original = (await request('localPaths', {})).paths;
      fields.replaceChildren();
      for (const [name, label] of Object.entries(labels)) {
        const row = document.createElement('label');
        row.className = 'set-row inline';
        row.dataset.path = name;           // (the Slideshow screen lists only its own two: images and music)
        row.textContent = label;
        const input = document.createElement('input');
        input.type = 'text';
        input.name = name;
        input.value = original[name];
        input.spellcheck = false;
        row.append(input);
        fields.append(row);
      }
      status.textContent = 'Use absolute paths inside a local media library. YouTube links stream directly.';
    } catch (e) { status.textContent = e.message; }
  });
  fields.addEventListener('input', () => { save.disabled = !Object.keys(edits()).length; });
  save.addEventListener('click', async () => {
    save.disabled = true;
    try {
      const result = await request('saveLocalPaths', { edits: edits() });
      fields.replaceChildren();
      openSetSec(null);
      status.textContent = result.msg;
      if (typeof toast === 'function') toast(result.msg);
    } catch (e) { status.textContent = e.message; save.disabled = false; }
  });
})();
