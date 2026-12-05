// Every long-lived Chart.js chart, by name. replaceChart destroys whatever was
// registered under the name before creating the new one, so a chart can't be orphaned
// (Chart.js throws "Canvas is already in use" if a canvas gets a second chart).
//
// Highlighting the prep chart must call getChart('prep').update() -- not
// update('none') -- to force full element re-resolution (see CLAUDE.md).

import Chart from 'chart.js/auto';

const registry = {};

export function replaceChart(name, target, config) {
    registry[name]?.destroy();
    registry[name] = new Chart(target, config);
    return registry[name];
}

export function getChart(name) {
    return registry[name] ?? null;
}

export function destroyChart(name) {
    registry[name]?.destroy();
    delete registry[name];
}
