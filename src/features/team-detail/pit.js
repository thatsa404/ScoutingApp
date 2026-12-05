// Team detail Data > Pit sub-tab: this team's row(s) from the event's pit-scouting sheet
// (localStorage pitData_<event>). Registers no window handlers.

export function renderPitTab(teamNumber) {
    const container = document.getElementById('tab-pit-data');
    if (!container) return;

    const eventKey = document.getElementById('eventKeyInput')?.value.trim().toLowerCase();
    const rawStr = eventKey ? localStorage.getItem(`pitData_${eventKey}`) : null;

    if (!rawStr) {
        container.innerHTML = `<p style="color:#64748b;font-style:italic;padding:16px 0;">No pit scouting data loaded. Sync a pit sheet from the Home tab.</p>`;
        return;
    }

    const rows = JSON.parse(rawStr);
    const tn = String(teamNumber);
    // Find row(s) where any column's value matches the team number (numeric or string)
    const teamRows = rows.filter(row =>
        Object.values(row).some(v => String(v).trim() === tn)
    );

    if (!teamRows.length) {
        container.innerHTML = `<p style="color:#64748b;font-style:italic;padding:16px 0;">No pit data found for team ${teamNumber}.</p>`;
        return;
    }

    const SKIP_VALUE = v => v == null || String(v).trim() === '';
    container.innerHTML = teamRows.map((row, idx) => {
        const fields = Object.entries(row).filter(([, v]) => !SKIP_VALUE(v));
        const cells = fields.map(([k, v]) => `
            <div style="padding:8px 12px;border-bottom:1px solid #1e293b;">
                <div style="color:#64748b;font-size:0.72em;font-weight:700;text-transform:uppercase;letter-spacing:0.05em;margin-bottom:2px;">${k}</div>
                <div style="color:#f1f5f9;font-size:0.92em;">${String(v)}</div>
            </div>`).join('');
        const heading = teamRows.length > 1
            ? `<div style="color:#94a3b8;font-size:0.8em;font-weight:700;padding:8px 12px;background:#0f172a;border-bottom:1px solid #334155;">Entry ${idx + 1}</div>`
            : '';
        return `<div style="background:#1e293b;border-radius:8px;overflow:hidden;margin-bottom:12px;">${heading}${cells}</div>`;
    }).join('');
}
