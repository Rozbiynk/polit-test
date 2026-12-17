// Заставка с проверкой капчи (API как у Turnstile, /_captcha/api.js):
// статусы сменяются, виджет появляется только если без нажатия никак (appearance: interaction-only),
// после успеха — «галочка» и плавный уход; при ошибке — сообщение и «Проверить ещё раз».
window.Gate = (() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const g = $('gate'), st = $('gst'), card = $('gcard'), cardText = $('gcardText'), retry = $('gretry');
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const t0 = Date.now();
  const say = s => { st.textContent = s; };
  const lines = ['Подготавливаем тест…', 'Проверяем браузер…', 'Почти готово…'];
  let li = 0, rot = setInterval(() => { if (li < lines.length - 1) say(lines[++li]); }, 1600);
  let wid = null, verify = null;

  function fail(msg, hint) {
    clearInterval(rot); g.classList.remove('done'); g.classList.add('err'); say(msg);
    card.classList.add('show'); cardText.textContent = hint || 'Проверьте интернет или отключите блокировщик для этой страницы.';
    retry.hidden = false;
  }
  retry.onclick = () => {
    if (window.turnstile && wid !== null) {
      g.classList.remove('err'); retry.hidden = true; card.classList.remove('show'); say('Проверяем браузер…');
      turnstile.reset(wid);
    } else location.reload();
  };

  // успех: короткая пауза, чтобы экран не «мигал» у быстрых соединений, затем уход
  function done(then) {
    clearInterval(rot); card.classList.remove('show'); g.classList.remove('err'); g.classList.add('done'); say('Готово');
    const leave = () => { g.classList.add('leave'); setTimeout(() => { g.hidden = true; then(); }, calm ? 0 : 420); };
    setTimeout(leave, calm ? 0 : Math.max(350, 900 - (Date.now() - t0)));
  }

  async function onToken(token) {
    clearInterval(rot); say('Проверяем…');
    try { await verify(token); }
    catch (e) { return fail('Не удалось пройти проверку.', e && e.message === 'busy' ? 'Слишком много попыток. Подождите минуту.' : undefined); }
  }

  // sitekey — из /api/config; check(token) должен создать сессию или бросить ошибку
  function challenge(sitekey, check) {
    verify = check;
    if (!sitekey) return fail('Проверка пока не настроена.', 'Тест скоро заработает — загляните чуть позже.');
    window.onTs = () => {
      wid = turnstile.render('#ts', {
        sitekey,
        appearance: 'interaction-only',
        language: 'ru',
        theme: matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark',
        callback: onToken,
        'before-interactive-callback': () => { clearInterval(rot); say('Нужно одно нажатие'); card.classList.add('show'); cardText.textContent = 'Ещё один шаг: подтвердите, что вы не робот.'; },
        'error-callback': () => { fail('Проверка не удалась.'); return true; },
        'expired-callback': () => turnstile.reset(wid),
        'timeout-callback': () => turnstile.reset(wid),
      });
    };
    setTimeout(() => { if (!window.turnstile) fail('Не загрузился модуль проверки.'); }, 15000);
    const s = document.createElement('script');
    s.src = '/_captcha/api.js?render=explicit&onload=onTs';
    s.async = true; s.onerror = () => fail('Не загрузился модуль проверки.');
    document.head.appendChild(s);
  }

  return {challenge, done, fail};
})();
