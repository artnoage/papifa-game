// Keep match setup usable before the game downloads Three.js or any venue assets.
export const FIELDS = {
  courtyard: {
    name: 'Monastery courtyard',
    load: () => import('./courtyard.js').then(module => module.addCourtyard),
  },
  meteora: {
    name: 'Meteora cliff-top',
    files: ['assets/models/venue_meteora.glb'],
    load: () => import('./venues-extra.js').then(module => module.addMeteora),
  },
  winter: {
    name: 'Winter monastery',
    files: ['assets/models/venue_winter.glb'],
    load: () => import('./venues-extra.js').then(module => module.addWinterMonastery),
  },
};

export const GAMEPLAYS = ['arcade', 'sim'];

// Arcade or Simulation: the URL wins, then the saved choice; a phone or tablet starts in Arcade (four buttons).
export function resolveGameplay(param, saved, touchOnly) {
  for (const v of [param, saved]) {
    const g = v?.trim().toLowerCase();
    if (GAMEPLAYS.includes(g)) return g;
  }
  return touchOnly ? 'arcade' : 'sim';
}

export function matchSetup(params, { savedGameplay = null, touchOnly = false } = {}) {
  const field = params.get('field')?.trim().toLowerCase();
  return {
    size: params.get('size') === '3' ? 3 : 5,
    field: Object.hasOwn(FIELDS, field) ? field : 'courtyard',
    gameplay: resolveGameplay(params.get('gameplay'), savedGameplay, touchOnly),
  };
}
