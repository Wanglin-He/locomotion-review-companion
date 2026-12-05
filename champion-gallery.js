(() => {
  'use strict';

  const grid = document.getElementById('champion-grid');
  const template = document.getElementById('champion-card-template');
  const player = document.getElementById('champion-player');
  const scene = document.getElementById('motion-canvas');
  const title = document.getElementById('motion-title');
  const status = document.getElementById('motion-status');
  const champions = window.icosChampionReplays ?? [];
  if (!grid || !template || !player || !scene || !title || !status) return;
  if (!champions.length) {
    status.textContent = 'No champion replays are available.';
    return;
  }

  let selection = 0;

  async function selectChampion(index, scroll = false) {
    const request = ++selection;
    cards.forEach((card, cardIndex) => card.setAttribute('aria-pressed', String(cardIndex === index)));
    title.textContent = 'Seed ' + champions[index].seed + ' champion';
    player.classList.add('is-loading');
    status.textContent = 'Loading replay…';
    status.hidden = false;
    if (scroll && scene.getBoundingClientRect().bottom <= 0) {
      const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      player.scrollIntoView({ block: 'start', behavior: reduceMotion ? 'instant' : 'smooth' });
    }
    try {
      const loaded = await playerReady;
      if (request === selection) await loaded.play(index);
    } catch {
      if (request === selection) status.textContent = 'The 3D player could not load. Reload the page to try again.';
    }
  }

  const cards = champions.map((champion, index) => {
    const card = template.content.firstElementChild.cloneNode(true);
    card.querySelector('.champion-card-title').textContent = 'Seed ' + champion.seed;
    card.querySelector('.champion-card-joints').textContent = champion.joints.join('');
    card.querySelector('img').src = 'assets/motion/champions/thumbnails/seed-' + champion.seed + '.webp';
    card.addEventListener('click', event => selectChampion(index, event.detail > 0));
    return card;
  });
  grid.replaceChildren(...cards);
  const playerReady = import('./motion-viewer.js').then(({ createMotionPlayer }) => createMotionPlayer(player));
  selectChampion(0);
})();
