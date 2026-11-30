// Evaluated inside the live app page by the CDP runner. Exercises the UI end to end.
(async () => {
  const $ = id => document.getElementById(id), sleep = ms => new Promise(r => setTimeout(r, ms)), R = [];
  const check = (name, ok, detail = "") => { R.push({ name, ok: !!ok, detail: String(detail) }); window.__R = R; };
  try {
    check('page booted', /Ready/.test($('status').textContent), $('status').textContent);
    check('six factory presets present', document.querySelectorAll('[data-preset]').length === 6);
    $('enable').click(); await sleep(700);
    check('audio enabled', /running/.test($('status').textContent), $('status').textContent);
    const key = document.querySelector('.key[data-note="57"]');
    key.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 7 })); await sleep(400);
    check('touch key starts a voice', $('voiceInfo').textContent.startsWith('1 '), $('voiceInfo').textContent);
    window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 7 })); await sleep(700);
    check('release stops the voice', $('voiceInfo').textContent.startsWith('0 '), $('voiceInfo').textContent);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true })); await sleep(300);
    check('computer key A plays C3', document.querySelector('.key[data-note="48"]').classList.contains('on'));
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'a', bubbles: true })); await sleep(200);
    // presets
    document.querySelector('[data-preset="weighted"]').click(); await sleep(200);
    check('factory preset applies', $('count').value === '48' && $('weight').value === 'prime');
    // stereo controls
    $('spMode').value = 'constellation'; $('spMode').dispatchEvent(new Event('input')); $('spWidth').value = 90; $('spWidth').dispatchEvent(new Event('input')); await sleep(200);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'h', bubbles: true })); await sleep(900);
    const corr = Number($('corr').textContent);
    check('stereo meters and correlation update while playing', Number.isFinite(corr) && corr < 0.98 && $('peakL').textContent !== '−∞', `corr ${$('corr').textContent}, L ${$('peakL').textContent}`);
    check('contributing partial count shown', Number($('contribMetric').textContent) > 0, $('contribMetric').textContent);
    $('monoAudition').click(); await sleep(500);
    check('mono audition makes channels identical', Number($('corr').textContent) > 0.999, $('corr').textContent);
    $('monoAudition').click();
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'h', bubbles: true })); await sleep(300);
    // live recording
    $('recStart').click(); await sleep(300);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'h', bubbles: true })); await sleep(1200);
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'h', bubbles: true })); await sleep(300);
    check('recording badge visible', $('recBadge').classList.contains('show'));
    $('recStop').click();
    for (let i = 0; i < 40 && !$('recResult').classList.contains('show'); i++) await sleep(150);
    const href = $('recDownload').href;
    let hdr = null;
    if (href) { const buf = await (await fetch(href)).arrayBuffer(); const v = new DataView(buf); hdr = { size: buf.byteLength, ch: v.getUint16(22, true), sr: v.getUint32(24, true), bits: v.getUint16(34, true) }; }
    check('live recording produces a 24-bit stereo WAV at the context rate', hdr && hdr.ch === 2 && hdr.bits === 24 && hdr.sr > 0 && hdr.size > 100000, JSON.stringify(hdr) + ' ' + $('recMsg').textContent);
    check('recording file name', /^RIEMANN-.+-\d{4}-\d{2}-\d{2}-\d{6}\.wav$/.test($('recDownload').download), $('recDownload').download);
    // offline render
    $('offSeconds').value = 2; $('offSeconds').dispatchEvent(new Event('input')); $('offRate').value = '96000';
    $('offRender').click();
    for (let i = 0; i < 80 && !$('offResult').classList.contains('show'); i++) await sleep(200);
    let oh = null;
    if ($('offDownload').href) { const buf = await (await fetch($('offDownload').href)).arrayBuffer(); const v = new DataView(buf); oh = { ch: v.getUint16(22, true), sr: v.getUint32(24, true), bits: v.getUint16(34, true), sec: (buf.byteLength - 44) / (v.getUint32(24, true) * v.getUint16(32, true)) }; }
    check('offline render produces a true 96 kHz WAV with release tail', oh && oh.sr === 96000 && oh.ch === 2 && oh.sec > 2.5, JSON.stringify(oh) + ' ' + $('offMsg').textContent);
    // presets: share link, library
    $('presetName').value = 'Smoke Test Sound';
    $('libSave').click(); await sleep(200);
    check('save to library', [...$('library').options].some(o => o.textContent === 'Smoke Test Sound'), $('libraryMsg').textContent);
    await $('shareLink').onclick(); await sleep(200);
    check('share link written to address bar', /#preset=[A-Za-z0-9_-]+$/.test(location.href), location.hash.length + ' chars');
    const shared = location.href;
    document.querySelector('[data-preset="pure"]').click(); await sleep(150);
    location.hash = shared.split('#')[1]; await sleep(400);
    check('opening the share link restores the sound', $('count').value === '48' && $('spMode').value === 'constellation' && $('spWidth').value === '90' && $('presetName').value === 'Smoke Test Sound', `count ${$('count').value} mode ${$('spMode').value}`);
    check('shared link does not autoplay', $('voiceInfo').textContent.startsWith('0 '));
    location.hash = 'preset=garbage!!'; await sleep(300);
    check('broken link fails gracefully with a message', /damaged|empty/.test($('bannerText').textContent), $('bannerText').textContent);
    // MIDI unsupported path stays harmless
    check('MIDI panel present', !!$('midiConnect'));

    // ---- 2.0 RC features ----
    check('Explore mode is the default and hides Studio controls', document.body.classList.contains('explore') && $('offRender').offsetParent === null);
    $('modeStudio').click(); await sleep(100);
    check('Studio mode reveals detailed controls without stopping anything', !document.body.classList.contains('explore') && $('offRender').offsetParent !== null);
    document.querySelector('[data-preset="dense"]').click(); await sleep(150);
    $('profile').value = 'mobile'; $('profile').dispatchEvent(new Event('change')); await sleep(150);
    check('Mobile profile discloses the reduced live partial count', /plays 64 of the 128/.test($('limitInfo').textContent) && $('count').value === '128', $('limitInfo').textContent);
    $('profile').value = 'auto'; $('profile').dispatchEvent(new Event('change')); await sleep(100);
    check('Automatic profile keeps the 1.x baseline (no reduction for 128 partials)', $('limitInfo').textContent === '', $('limitInfo').textContent);
    $('favorite').click(); await sleep(100);
    check('favourite a factory preset', [...$('library').querySelectorAll('optgroup')].some(g => /Favourites/.test(g.label) && g.textContent.includes('Dense spectrum')));
    check('library shows Factory and Recently used groups', ['Factory', 'Recently used'].every(l => [...$('library').querySelectorAll('optgroup')].some(g => g.label === l)));
    $('qrOpen').click(); await sleep(200);
    window.__qr = $('qrCanvas').toDataURL('image/png'); window.__qrUrl = location.origin + location.pathname + '#preset=';
    check('QR code drawn for the share link (ECC M, quiet zone)', /error correction M/.test($('qrInfo').textContent), $('qrInfo').textContent);
    // timeline: record events only, play, stop
    document.querySelector('[data-preset="pure"]').click(); await sleep(100);
    $('tlRecord').click(); await sleep(300);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'h', bubbles: true })); await sleep(500);
    $('count').value = 12; $('count').dispatchEvent(new Event('input')); await sleep(300);
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'h', bubbles: true })); await sleep(200);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true })); await sleep(300);
    $('tlStop').click(); await sleep(200);
    check('timeline records notes and knob changes', /2 notes/.test($('tlInfo').textContent) && !$('smfExport').disabled, $('tlInfo').textContent);
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'j', bubbles: true }));
    $('smfExport').click(); await sleep(200);
    check('MIDI export reports notes and what MIDI cannot carry', /Exported 2 notes/.test($('smfInfo').textContent) && /not representable/.test($('smfInfo').textContent), $('smfInfo').textContent.slice(0, 120));
    $('offRate').value = '48000'; $('offResult').classList.remove('show');
    $('tlRender').click();
    for (let i = 0; i < 60 && !/Session rendered/.test($('offMsg').textContent); i++) await sleep(200);
    check('session renders offline through the same engine', /Session rendered/.test($('offMsg').textContent), $('offMsg').textContent.slice(0, 160));
    $('stemGroups').value = '4'; $('stemGroups').dispatchEvent(new Event('change')); await sleep(50);
    $('stemRender').click();
    for (let i = 0; i < 150 && !$('stemResult').classList.contains('show') && !/failed|cancel/i.test($('stemMsg').textContent); i++) await sleep(200);
    let zipOk = false;
    if ($('stemDownload').href) { const b = new Uint8Array(await (await fetch($('stemDownload').href)).arrayBuffer()); zipOk = b[0] === 0x50 && b[1] === 0x4b && b.length > 10000; }
    check('stems ZIP with reconstruction report', zipOk && /sum to the dry mix/.test($('stemMsg').textContent), $('stemMsg').textContent.slice(0, 200));
    $('diag').open = true; $('diag').dispatchEvent(new Event('toggle')); await sleep(1200);
    const diagText = $('diagKv').textContent;
    check('diagnostics panel reports engine state honestly', /Sample rate/.test(diagText) && /unavailable/.test(diagText) && !/NaN/.test(diagText), diagText.slice(0, 160));
    $('modeExplore').click();
    $('panicTop').click(); await sleep(200);
    check('panic leaves no voices', $('voiceInfo').textContent.startsWith('0 '));
  } catch (e) { check('smoke harness', false, e && e.stack || e); }
  return JSON.stringify(R);
})().then(r => { window.__res = r; });
