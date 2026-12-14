/* Sorcery — Cocktail data loader */

const TIERS = ['tavern', 'merchant', 'alchemist', 'archmage'];

let cocktails = [];
let loading = null;

// Loads the menu once. A failed load is forgotten so the next call retries.
export function loadCocktails() {
  if (!loading) {
    loading = Promise.all(TIERS.map(t => fetch(`/data/${t}.json`).then(r => {
      if (!r.ok) throw new Error(`data/${t}.json: HTTP ${r.status}`);
      return r.json();
    }))).then(results => {
      cocktails = results.flat();
      return cocktails;
    }).catch(err => {
      loading = null;
      throw err;
    });
  }
  return loading;
}

export function getCocktails() {
  return cocktails;
}
