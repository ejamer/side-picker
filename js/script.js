import { get, escapeHtml, shuffle, handleEnter, generateSessionId, encodeData, decodeData, copyToClipboard } from './utils.js';
import { SCORES, getScore, findOptimalAssignment } from './optimization.js';
import { setupDragAndDrop, refreshListsForCard } from './dragdrop.js';
import { initGuest, isGuestMode, parseGuestMode, enterGuestMode, onGuestNameChange, onGuestNoPreferenceChange, verifyOtp, joinOpenSession, submitPicks, resubmitPicks, copyMyPicks, resendOtp } from './guest.js';


// --- Supabase Config ---
// Credentials are loaded from config.js (gitignored).
// See config.example.js for the format, and the GitHub Actions workflow
// for how secrets are injected at deploy time.
const sb = (typeof SUPABASE_URL !== 'undefined' && SUPABASE_URL !== 'YOUR_SUPABASE_URL')
    ? window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY)
    : null;

// --- App State ---
let currentUser = null;       // authenticated organizer
let currentSessionId = null;  // active session ID (DB row)
let currentSession = null;    // full session row
let playersChannel = null;    // realtime subscription on session_players
let sessionChannel = null;    // realtime subscription on sessions (used by players)

const state = {
    factions: [],
    players: [],   // mirrors session_players; kept in sync by realtime subscription
    sessionName: '',
    gameTitle: '',
    mode: 'anon-closed',    // 'verified' | 'anon-closed' | 'anon-open'
    optMode: 'total',        // 'total' | 'fairness'
    discord: { url: '', enabled: false },
    maxPlayers: null
};


// --- Theme Management ---
function initTheme() {
    const savedTheme = localStorage.getItem('side_picker_theme');
    const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    if (savedTheme === 'light' || (!savedTheme && !prefersDark)) {
        document.documentElement.setAttribute('data-theme', 'light');
        updateThemeIcon('light');
    } else {
        document.documentElement.removeAttribute('data-theme');
        updateThemeIcon('dark');
    }
}

function toggleTheme() {
    const currentTheme = document.documentElement.getAttribute('data-theme');
    const newTheme = currentTheme === 'light' ? 'dark' : 'light';
    if (newTheme === 'light') {
        document.documentElement.setAttribute('data-theme', 'light');
        localStorage.setItem('side_picker_theme', 'light');
    } else {
        document.documentElement.removeAttribute('data-theme');
        localStorage.setItem('side_picker_theme', 'dark');
    }
    updateThemeIcon(newTheme);
}

function updateThemeIcon(theme) {
    const btn = document.getElementById('theme-toggle');
    if (!btn) return;
    const sun = btn.querySelector('.icon-sun');
    const moon = btn.querySelector('.icon-moon');
    if (theme === 'light') {
        sun.style.display = 'none';
        moon.style.display = 'block';
        btn.setAttribute('aria-label', 'Switch to Dark Mode');
        btn.title = 'Switch to Dark Mode';
    } else {
        sun.style.display = 'block';
        moon.style.display = 'none';
        btn.setAttribute('aria-label', 'Switch to Light Mode');
        btn.title = 'Switch to Light Mode';
    }
}

initTheme();


// --- Toast Notifications ---
function showToast(type, title, message) {
    const container = get('toast-container');
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;

    let icon = '';
    if (type === 'success') icon = '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"></path><polyline points="22 4 12 14.01 9 11.01"></polyline></svg>';
    else if (type === 'error') icon = '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="8" x2="12" y2="12"></line><line x1="12" y1="16" x2="12.01" y2="16"></line></svg>';
    else icon = '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="16" x2="12" y2="12"></line><line x1="12" y1="8" x2="12.01" y2="8"></line></svg>';

    toast.innerHTML = `
        ${icon}
        <div class="toast-content">
            <div class="toast-title">${escapeHtml(title)}</div>
            <div class="toast-message">${escapeHtml(message)}</div>
        </div>
    `;
    container.appendChild(toast);

    setTimeout(() => {
        toast.classList.add('hiding');
        toast.addEventListener('animationend', () => toast.remove());
    }, 4000);
}


// --- View Navigation ---
function nextStep(viewId) {
    if (viewId === 'view-players') {
        if (state.factions.length === 0) {
            showToast('error', 'No Factions', "Please add at least one faction.");
            return;
        }
    }
    switchView(viewId);
}

function prevStep(viewId) { switchView(viewId); }

function switchView(viewId) {
    document.querySelectorAll('.view').forEach(el => el.classList.remove('active'));
    get(viewId).classList.add('active');
}


// --- Modal Management ---
function openInfoModal() {
    get('modal-overlay').classList.add('active');
    get('info-modal').classList.add('active');
}

function showConfirm(title, message, callback, btnText = 'Confirm', btnClass = 'primary', onCancel = null) {
    get('confirm-title').textContent = title;
    get('confirm-message').textContent = message;

    const confirmBtn = get('confirm-btn');
    confirmBtn.textContent = btnText;
    confirmBtn.className = `btn ${btnClass}`;
    confirmBtn.onclick = () => { closeModal('confirm-modal'); callback(); };

    get('confirm-cancel-btn').onclick = () => {
        closeModal('confirm-modal');
        if (onCancel) onCancel();
    };

    get('modal-overlay').classList.add('active');
    get('confirm-modal').classList.add('active');
}

function closeModal(id) {
    const modal = get(id);
    if (modal) modal.classList.remove('active');
    if (document.querySelectorAll('.modal.active').length === 0) {
        get('modal-overlay').classList.remove('active');
    }
}

function closeModals() {
    document.querySelectorAll('.modal, .modal-overlay').forEach(el => el.classList.remove('active'));
}


// --- Auth ---
async function signIn(email) {
    if (!sb) return showToast('error', 'Not Configured', 'Supabase is not configured.');
    const redirectTo = location.origin + location.pathname;
    const { error } = await sb.auth.signInWithOtp({ email, options: { emailRedirectTo: redirectTo } });
    if (error) showToast('error', 'Sign In Failed', error.message);
    else showToast('success', 'Magic Link Sent', `Check your inbox at ${email}.`);
}

async function signOut() {
    if (!sb) return;
    await sb.auth.signOut();
    currentUser = null;
    currentSessionId = null;
    currentSession = null;
    switchView('view-auth');
}

async function initAuth() {
    if (!sb) {
        renderHomeSessions([]);
        switchView('view-home');
        return;
    }

    const { data: { session } } = await sb.auth.getSession();
    if (session) {
        currentUser = session.user;
        await loadUserSessions();
        switchView('view-home');
    } else {
        switchView('view-auth');
    }

    sb.auth.onAuthStateChange(async (event, session) => {
        if (event === 'SIGNED_IN' && session) {
            currentUser = session.user;
            await loadUserSessions();
            switchView('view-home');
        } else if (event === 'SIGNED_OUT') {
            currentUser = null;
            switchView('view-auth');
        }
    });
}


// --- Home Screen ---
async function goHome() {
    if (currentUser && sb) await loadUserSessions();
    else renderHomeSessions([]);
    switchView('view-home');
}

async function loadUserSessions() {
    if (!sb || !currentUser) { renderHomeSessions([]); return; }
    const { data, error } = await sb.from('sessions')
        .select('*')
        .eq('organizer_id', currentUser.id)
        .order('updated_at', { ascending: false });
    if (error) { showToast('error', 'Error', 'Could not load sessions.'); return; }
    renderHomeSessions(data || []);
}

function renderHomeSessions(sessions) {
    const container = get('home-session-list');
    container.innerHTML = '';

    if (!sessions || sessions.length === 0) {
        container.innerHTML = '<div class="empty-state">No saved sessions yet</div>';
        return;
    }

    const template = get('template-session-card');
    sessions.forEach(session => {
        const clone = template.content.cloneNode(true);
        const card = clone.querySelector('.session-card');

        const name = (session.session_name || '').trim() || session.id;
        const fc = (session.factions || []).length;
        const game = (session.game_title || '').trim();
        const modeLabel = { 'verified': 'Verified', 'anon-closed': 'Closed', 'anon-open': 'Open' }[session.mode] || '';

        clone.querySelector('.sc-name').textContent = name;
        clone.querySelector('.sc-meta').textContent =
            `${game ? game + ' · ' : ''}${fc} faction${fc === 1 ? '' : 's'}${modeLabel ? ' · ' + modeLabel : ''}`;
        clone.querySelector('.sc-date').textContent = new Date(session.updated_at).toLocaleString();

        if (session.id === currentSessionId) card.classList.add('active-session');

        clone.querySelector('.sc-resume').onclick = () => resumeSession(session.id);
        clone.querySelector('.sc-delete').onclick = (e) => {
            e.stopPropagation();
            deleteSessionDb(session.id, loadUserSessions);
        };

        container.appendChild(clone);
    });
}

async function resumeSession(sessionId) {
    if (!sb) return showToast('error', 'Error', 'Supabase not configured.');

    const { data: session, error } = await sb.from('sessions').select('*').eq('id', sessionId).single();
    if (error || !session) { showToast('error', 'Error', 'Session not found.'); await loadUserSessions(); return; }

    await _loadSessionIntoState(session);
    switchView(state.players.length > 0 ? 'view-players' : 'view-factions');
    showToast('success', 'Resumed', `Loaded "${state.sessionName || sessionId}".`);
}

async function _loadSessionIntoState(session) {
    currentSessionId = session.id;
    currentSession = session;

    state.factions = session.factions || [];
    state.sessionName = session.session_name || '';
    state.gameTitle = session.game_title || '';
    state.mode = session.mode || 'anon-closed';
    state.optMode = session.opt_mode || 'total';
    state.discord = { url: session.discord_url || '', enabled: session.discord_enabled || false };
    state.maxPlayers = session.max_players || null;

    const { data: players } = await sb.from('session_players').select('*').eq('session_id', session.id);
    state.players = (players || []).map(rowToPlayer);

    renderFactions();
    renderPlayers();
    syncSessionMetaInputs();
    syncModeInputs();
    renderPicksStatus();

    get('discord-webhook').value = state.discord.url || '';
    get('send-to-discord').checked = state.discord.enabled || false;

    subscribeToPlayers(session.id);
}

function deleteSessionDb(sessionId, onSuccess) {
    showConfirm(
        'Delete Session?',
        'Are you sure you want to delete this session? This cannot be undone.',
        async () => {
            const { error } = await sb.from('sessions').delete().eq('id', sessionId);
            if (error) showToast('error', 'Error', 'Could not delete session.');
            else { showToast('info', 'Deleted', 'Session deleted.'); if (onSuccess) onSuccess(); }
        },
        'Delete', 'danger'
    );
}

async function startNewSession() {
    if (!sb || !currentUser) {
        showToast('error', 'Not Signed In', 'Please sign in to create sessions.');
        return;
    }

    const sessionId = generateSessionId();
    const row = {
        id: sessionId,
        organizer_id: currentUser.id,
        session_name: '',
        game_title: '',
        factions: [],
        mode: 'anon-closed',
        opt_mode: 'total',
        discord_url: '',
        discord_enabled: false,
        status: 'collecting'
    };

    const { error } = await sb.from('sessions').insert(row);
    if (error) { showToast('error', 'Error', 'Could not create session.'); return; }

    await _loadSessionIntoState(row);
    switchView('view-factions');
    get('session-name-input').focus();
}


// --- Session Sync (DB) ---
let _syncTimer = null;
function syncSession() {
    clearTimeout(_syncTimer);
    _syncTimer = setTimeout(_doSyncSession, 500);
}

async function _doSyncSession() {
    if (!sb || !currentSessionId) return;
    await sb.from('sessions').update({
        session_name: state.sessionName,
        game_title: state.gameTitle,
        factions: state.factions,
        mode: state.mode,
        opt_mode: state.optMode,
        discord_url: state.discord.url,
        discord_enabled: state.discord.enabled,
        max_players: state.maxPlayers,
        updated_at: new Date().toISOString()
    }).eq('id', currentSessionId);
}

async function subscribeToPlayers(sessionId) {
    if (!sb) return;
    if (playersChannel) { await sb.removeChannel(playersChannel); playersChannel = null; }

    playersChannel = sb.channel(`players:${sessionId}`)
        .on('postgres_changes', {
            event: '*', schema: 'public', table: 'session_players',
            filter: `session_id=eq.${sessionId}`
        }, onPlayerChange)
        .subscribe();
}

async function subscribeToSession(sessionId) {
    if (!sb) return;
    if (sessionChannel) { await sb.removeChannel(sessionChannel); sessionChannel = null; }

    sessionChannel = sb.channel(`session:${sessionId}`)
        .on('postgres_changes', {
            event: 'UPDATE', schema: 'public', table: 'sessions',
            filter: `id=eq.${sessionId}`
        }, payload => onSessionChange(payload.new))
        .subscribe();
}

function onPlayerChange(payload) {
    const { eventType, new: newRow, old: oldRow } = payload;

    if (eventType === 'INSERT') {
        if (!state.players.find(p => p.id === newRow.id)) {
            state.players.push(rowToPlayer(newRow));
            if (!isGuestMode) showToast('info', 'Player Joined', `${newRow.name} joined.`);
        }
    } else if (eventType === 'UPDATE') {
        const idx = state.players.findIndex(p => p.id === newRow.id);
        const wasSubmitted = idx >= 0 ? !!state.players[idx].submittedAt : false;
        if (idx >= 0) state.players[idx] = rowToPlayer(newRow);
        else state.players.push(rowToPlayer(newRow));
        if (newRow.submitted_at && !wasSubmitted && !isGuestMode) {
            showToast('info', 'Pick Received', `${newRow.name} submitted their picks.`);
        }
    } else if (eventType === 'DELETE') {
        state.players = state.players.filter(p => p.id !== oldRow.id);
    }

    renderPlayers();
    renderPicksStatus();
    checkAutoOptimize();
}

function rowToPlayer(row) {
    return {
        id: row.id,
        name: row.name,
        email: row.email || '',
        preferences: row.preferences || [],
        bans: row.bans || [],
        locked: row.locked || false,
        noPreference: row.no_preference || false,
        expanded: true,
        submittedAt: row.submitted_at || null,
        verified: row.verified || false
    };
}

function onSessionChange(row) {
    if (row.status === 'closed' && row.result_json && isGuestMode) {
        enterSharedResultsMode(row.result_json);
    }
}

let isOptimizing = false;

function checkAutoOptimize() {
    if (!currentSessionId || state.players.length === 0 || isOptimizing) return;
    const mode = state.mode;
    const players = state.players;

    let shouldOptimize = false;
    if (mode === 'verified') {
        shouldOptimize = players.every(p => p.submittedAt && p.verified);
    } else if (mode === 'anon-closed') {
        shouldOptimize = players.every(p => p.submittedAt);
    } else if (mode === 'anon-open' && state.maxPlayers) {
        shouldOptimize = players.filter(p => p.submittedAt).length >= state.maxPlayers;
    }

    if (shouldOptimize) {
        isOptimizing = true;
        showToast('success', 'All Picks In', 'Running optimization…');
        setTimeout(calculateOptimization, 800);
    }
}


// --- Presets (DB-backed) ---
const DEFAULT_PRESETS = {
    "Here I Stand": ["England", "France", "Habsburg Empire", "Ottoman Empire", "Protestant Reformation", "The Papacy"]
};

async function getPresets() {
    if (!sb || !currentUser) return { ...DEFAULT_PRESETS };
    const { data, error } = await sb.from('presets').select('name, factions').eq('organizer_id', currentUser.id);
    if (error) return {};
    const result = {};
    (data || []).forEach(p => { result[p.name] = p.factions; });
    if (Object.keys(result).length === 0) return { ...DEFAULT_PRESETS };
    return result;
}

async function renderPresetOptions() {
    const select = get('game-select');
    const current = select.value;
    const presets = await getPresets();

    select.innerHTML = '<option value="custom">Custom (Manual Entry)</option>';
    Object.keys(presets).sort((a, b) => a.localeCompare(b)).forEach(name => {
        const opt = document.createElement('option');
        opt.value = name;
        opt.textContent = name;
        select.appendChild(opt);
    });

    select.value = [...select.options].some(o => o.value === current) ? current : 'custom';
    return presets;
}

async function loadPreset() {
    const select = get('game-select');
    const name = select.value;
    if (name === 'custom') return;

    const presets = await getPresets();
    const factions = presets[name];
    if (!factions) { await renderPresetOptions(); return; }

    const applyPreset = () => {
        state.factions = [...factions];
        state.gameTitle = name;
        syncSessionMetaInputs();
        syncSession();
        renderFactions();
        updateAllPlayerFactions();
        showToast('success', 'Preset Loaded', `Loaded ${factions.length} factions.`);
    };

    if (state.factions.length > 0) {
        showConfirm(
            'Overwrite Factions?',
            `Loading "${name}" will replace all current factions.`,
            applyPreset, 'Load Preset', 'accent',
            () => { select.value = 'custom'; }
        );
    } else {
        applyPreset();
    }
}


// --- Session Metadata ---
function onSessionMetaInput() {
    state.sessionName = get('session-name-input').value;
    state.gameTitle = get('game-title-input').value;
    syncSession();
}

function syncSessionMetaInputs() {
    const nameInput = get('session-name-input');
    const gameInput = get('game-title-input');
    if (nameInput) nameInput.value = state.sessionName || '';
    if (gameInput) gameInput.value = state.gameTitle || '';
}

function onModeChange() {
    const selected = document.querySelector('input[name="session-mode"]:checked');
    if (!selected) return;
    state.mode = selected.value;
    syncSession();
    updateModeVisibility();
}

function syncModeInputs() {
    const radio = document.querySelector(`input[name="session-mode"][value="${state.mode}"]`);
    if (radio) radio.checked = true;
    updateModeVisibility();

    const optRadio = document.querySelector(`input[name="opt-mode"][value="${state.optMode}"]`);
    if (optRadio) optRadio.checked = true;

    const maxInput = get('max-players-input');
    if (maxInput) maxInput.value = state.maxPlayers || '';
}

function onOptModeChange() {
    const selected = document.querySelector('input[name="opt-mode"]:checked');
    if (!selected) return;
    state.optMode = selected.value;
    syncSession();
}

function updateModeVisibility() {
    const maxPlayersRow = get('max-players-row');
    if (maxPlayersRow) maxPlayersRow.style.display = state.mode === 'anon-open' ? 'block' : 'none';

    const addPlayerSection = get('add-player-section');
    if (addPlayerSection) addPlayerSection.style.display = state.mode === 'anon-open' ? 'none' : '';
}

function onMaxPlayersInput() {
    const val = parseInt(get('max-players-input').value, 10);
    state.maxPlayers = isNaN(val) || val < 1 ? null : val;
    syncSession();
}


// --- Faction Setup ---
function addFaction() {
    const input = get('faction-input');
    const name = input.value.trim();

    if (name && !state.factions.includes(name)) {
        state.factions.push(name);
        const select = get('game-select');
        if (select.value !== 'custom') select.value = 'custom';
        syncSession();
        renderFactions();
        input.value = '';
        updateAllPlayerFactions();
    } else if (state.factions.includes(name)) {
        showToast('error', 'Duplicate', "Faction already exists!");
    }
    input.focus();
}

function removeFaction(btn) {
    const tag = btn.closest('.tag');
    const name = tag.querySelector('.name').textContent;
    state.factions = state.factions.filter(f => f !== name);
    const select = get('game-select');
    if (select.value !== 'custom') select.value = 'custom';
    syncSession();
    renderFactions();
    updateAllPlayerFactions();
}

function renderFactions() {
    const container = get('faction-list');
    container.innerHTML = '';

    state.factions.sort((a, b) => a.localeCompare(b));

    if (state.factions.length === 0) {
        container.innerHTML = '<div class="empty-state">No factions added yet</div>';
        return;
    }

    const template = get('template-faction-tag');
    state.factions.forEach(faction => {
        const clone = template.content.cloneNode(true);
        clone.querySelector('.name').textContent = faction;
        container.appendChild(clone);
    });
}


// --- Player Setup ---
async function addPlayer() {
    const input = get('player-input');
    const name = input.value.trim();
    if (!name) { input.focus(); return; }

    if (!sb || !currentSessionId) {
        state.players.push({ id: 'p' + Date.now(), name, preferences: [], bans: [], locked: false, noPreference: false, expanded: true, submittedAt: null, verified: false });
        renderPlayers();
        input.value = '';
        input.focus();
        return;
    }

    const { error } = await sb.from('session_players').insert({ session_id: currentSessionId, name });
    if (error) {
        if (error.code === '23505') showToast('error', 'Duplicate', 'A player with that name already exists.');
        else showToast('error', 'Error', 'Could not add player.');
    } else {
        input.value = '';
    }
    input.focus();
}

async function removePlayer(event, btn) {
    event.stopPropagation();
    const card = btn.closest('.player-card');
    const playerId = card.getAttribute('data-player-id');
    const player = state.players.find(p => p.id === playerId);
    if (!player) return;

    if (!sb || !currentSessionId) {
        state.players = state.players.filter(p => p.id !== playerId);
        renderPlayers();
        return;
    }

    const { error } = await sb.from('session_players').delete().eq('id', playerId);
    if (error) showToast('error', 'Error', 'Could not remove player.');
    // realtime updates state
}

async function updatePlayerName(element) {
    const card = element.closest('.player-card');
    const playerId = card.getAttribute('data-player-id');
    const newName = element.textContent.trim();
    const player = state.players.find(p => p.id === playerId);

    if (!newName) { if (player) element.textContent = player.name; return; }
    if (!player || player.name === newName) return;

    if (!sb) { player.name = newName; return; }

    const { error } = await sb.from('session_players').update({ name: newName }).eq('id', playerId);
    if (error) { element.textContent = player.name; showToast('error', 'Error', 'Could not rename player.'); }
    // realtime updates state
}

function handleNameEdit(event, element) {
    if (event.key === 'Enter') { event.preventDefault(); element.blur(); }
}

function clearPlayerChoices(btn) {
    const card = btn.closest('.player-card');
    const playerId = card.getAttribute('data-player-id');
    const player = state.players.find(p => p.id === playerId);
    if (!player) return;

    showConfirm(
        'Reset Choices?',
        `Clear all preferences for ${player.name}?`,
        async () => {
            player.preferences = [];
            player.bans = [];
            player.noPreference = false;
            await savePlayerPicks(player);
            const availableList = card.querySelector('.available-list');
            const prefList = card.querySelector('.preference-list');
            const banList = card.querySelector('.banned-list');
            refreshListsForCard(player, availableList, prefList, banList, state.factions);
            showToast('info', 'Choices Cleared', `Reset for ${player.name}`);
        },
        'Clear Choices', 'secondary'
    );
}

async function togglePlayerLock(event, btn) {
    event.stopPropagation();
    const card = btn.closest('.player-card');
    const playerId = card.getAttribute('data-player-id');
    const player = state.players.find(p => p.id === playerId);
    if (!player) return;
    player.locked = !player.locked;
    if (sb && currentSessionId) await sb.from('session_players').update({ locked: player.locked }).eq('id', playerId);
    renderPlayers();
}

async function togglePlayerNoPreference(event, btn) {
    event.stopPropagation();
    const card = btn.closest('.player-card');
    const playerId = card.getAttribute('data-player-id');
    const player = state.players.find(p => p.id === playerId);
    if (!player) return;
    player.noPreference = !player.noPreference;
    await savePlayerPicks(player);
    renderPlayers();
}

function togglePlayerCard(header) {
    const card = header.closest('.player-card');
    const playerId = card.getAttribute('data-player-id');
    const player = state.players.find(p => p.id === playerId);
    if (player) {
        player.expanded = !player.expanded;
        card.classList.toggle('active');
    }
}

function renderPlayers() {
    const container = get('players-container');
    container.innerHTML = '';

    if (state.players.length === 0) {
        container.innerHTML = '<div class="empty-state">No players added yet</div>';
        return;
    }

    const template = get('template-player-card');
    state.players.forEach(player => {
        const clone = template.content.cloneNode(true);
        const card = clone.querySelector('.player-card');
        card.setAttribute('data-player-id', player.id);
        if (player.expanded) card.classList.add('active');

        clone.querySelector('.player-name').textContent = player.name;

        const lockBtn = clone.querySelector('.unlock');
        if (player.locked) {
            lockBtn.querySelector('.locked').style.display = 'inline';
            lockBtn.querySelector('.unlocked').style.display = 'none';
            lockBtn.title = "Unlock randomization";
            card.classList.add('locked-mode');
        } else {
            lockBtn.querySelector('.locked').style.display = 'none';
            lockBtn.querySelector('.unlocked').style.display = 'inline';
            lockBtn.title = "Lock randomization";
        }

        const availableList = clone.querySelector('.available-list');
        const prefList = clone.querySelector('.preference-list');
        const banList = clone.querySelector('.banned-list');
        refreshListsForCard(player, availableList, prefList, banList, state.factions);
        setupDragAndDrop(availableList, prefList, banList, player, savePlayerPicks);

        const npCheckbox = clone.querySelector('.no-preference-check');
        if (npCheckbox) {
            npCheckbox.checked = player.noPreference || false;
            npCheckbox.onchange = (e) => togglePlayerNoPreference(e, e.target);
        }

        if (player.submittedAt) {
            const badge = document.createElement('span');
            badge.className = 'submitted-badge';
            badge.textContent = '✓';
            badge.title = 'Submitted picks';
            clone.querySelector('.player-header').appendChild(badge);
        }

        container.appendChild(clone);
    });
}

async function updateAllPlayerFactions() {
    state.players.forEach(p => {
        p.preferences = p.preferences.filter(f => state.factions.includes(f));
        p.bans = p.bans.filter(f => state.factions.includes(f));
    });
    renderPlayers();
}

async function savePlayerPicks(player) {
    if (!sb || !currentSessionId) return;
    await sb.from('session_players').update({
        preferences: player.preferences,
        bans: player.bans,
        no_preference: player.noPreference
    }).eq('id', player.id);
}


// --- Picks Status Panel ---
function renderPicksStatus() {
    const panel = get('picks-status-panel');
    if (!currentSessionId || state.mode === 'anon-open') {
        panel.style.display = 'none';
        return;
    }

    const roster = state.players;
    if (roster.length === 0) { panel.style.display = 'none'; return; }

    const submitted = roster.filter(p => p.submittedAt).length;
    panel.style.display = 'block';
    get('picks-status-count').textContent = `${submitted} / ${roster.length}`;
    get('picks-status-list').innerHTML = roster.map(p => {
        const done = !!p.submittedAt;
        return `<span class="picks-status-player ${done ? 'submitted' : 'pending'}">${escapeHtml(p.name)}${done ? ' ✓' : ''}</span>`;
    }).join('');
}


// --- Randomization ---
function randomizeAllPreferences() {
    if (state.players.length === 0) { showToast('error', 'No Players', "Add players first!"); return; }

    showConfirm(
        'Randomize Everything?',
        'This will randomly assign preferences and bans for ALL players (except locked ones).',
        async () => {
            let count = 0;
            for (const player of state.players) {
                if (player.locked) continue;
                count++;
                const shuffled = shuffle([...state.factions]);
                const numPrefs = Math.floor(Math.random() * shuffled.length) + 1;
                const remaining = shuffled.length - numPrefs;
                const numBans = Math.floor(Math.random() * (remaining + 1));
                player.preferences = shuffled.slice(0, numPrefs);
                player.bans = shuffled.slice(numPrefs, numPrefs + numBans);
                await savePlayerPicks(player);
            }
            renderPlayers();
            showToast('success', 'Randomized', `Updated choices for ${count} players.`);
        },
        'Randomize', 'accent'
    );
}


// --- Discord ---
const delay = ms => new Promise(res => setTimeout(res, ms));

async function postToDiscord(url, payload) {
    try {
        const response = await fetch(url, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        if (!response.ok) console.error("Discord Error:", response.status);
    } catch (e) { console.error("Discord Network Error:", e); }
}

async function sendToDiscord(url, result, players) {
    const goalText = document.querySelector('input[name="opt-mode"]:checked').parentElement.querySelector('strong').textContent;
    await postToDiscord(url, { content: `🎲 **Side Picker Optimization Initiated**\n**Goal:** ${goalText}` });

    const sortedPlayers = [...players].sort((a, b) => a.name.localeCompare(b.name));
    for (const p of sortedPlayers) {
        await delay(300);
        let prefs;
        if (p.noPreference) {
            prefs = p.preferences.length > 0 ? "• " + p.preferences.join('\n• ') : "*No preferences selected*";
        } else {
            prefs = p.preferences.length > 0 ? p.preferences.map((f, i) => `${i + 1}. ${f}`).join('\n') : "*No strict preferences*";
        }
        const bans = p.bans.length > 0 ? p.bans.join(', ') : "*No bans*";
        await postToDiscord(url, {
            embeds: [{ author: { name: p.name }, color: 10181046, fields: [{ name: "💚 Preferences", value: prefs, inline: true }, { name: "❌ Bans", value: bans, inline: true }] }]
        });
    }

    await delay(500);
    const fields = [];
    sortedPlayers.forEach(p => {
        const faction = result.assignment[p.id];
        const score = getScore(p, faction);
        let icon = "😐";
        if (score > 5) icon = "🤩";
        else if (score > 0) icon = "🙂";
        else if (score < 0) icon = "🤬";
        fields.push({ name: `${icon} ${p.name}`, value: `**${faction}**`, inline: true });
    });

    await postToDiscord(url, {
        embeds: [{ title: "🏆 Final Assignments", description: `**Total Happiness:** ${get('total-score').textContent}`, color: 3900382, fields, footer: { text: "Side Picker • Game Night Optimized" }, timestamp: new Date().toISOString() }]
    });
}


// --- Optimization & Results ---
let lastResults = null;

function buildResultCard({ name, faction, note, score, index }) {
    const card = document.createElement('div');
    card.className = 'result-card';
    card.style.animationDelay = `${index * 0.1}s`;

    const badgeClass = score < 0 ? 'score-badge negative' : 'score-badge';
    const scoreLabel = score >= 0 ? `+${score}` : `${score}`;

    card.innerHTML = `
        <div class="player">${escapeHtml(name)}</div>
        <div class="assigned-faction">${escapeHtml(faction)}</div>
        <div class="${badgeClass}">${escapeHtml(note)} (${scoreLabel})</div>
    `;
    return card;
}

function displayResults(result) {
    const container = get('results-container');
    container.innerHTML = '';

    const maxPossible = state.players.length * SCORES.rank1;
    const percent = maxPossible > 0 ? Math.round((result.score / maxPossible) * 100) : 0;
    get('total-score').textContent = `${percent}%`;

    const sessionName = (state.sessionName || '').trim();
    const gameTitle = (state.gameTitle || '').trim();
    const subtitleParts = [sessionName, gameTitle].filter(Boolean);
    get('results-subtitle').textContent = subtitleParts.length ? subtitleParts.join(' · ') : 'The happiness algorithm has spoken.';

    const goalEl = document.querySelector('input[name="opt-mode"]:checked');
    const goalText = goalEl ? goalEl.parentElement.querySelector('strong').textContent : '';

    const shareRows = [];
    state.players.forEach((p, index) => {
        const assignedFaction = result.assignment[p.id];
        const score = getScore(p, assignedFaction);

        let note = "Neutral";
        if (p.preferences.includes(assignedFaction)) note = p.noPreference ? "Choice" : `Choice #${p.preferences.indexOf(assignedFaction) + 1}`;
        else if (p.bans.includes(assignedFaction)) note = "BANNED (Forced)";

        container.appendChild(buildResultCard({ name: p.name, faction: assignedFaction, note, score, index }));
        shareRows.push({ n: p.name, f: assignedFaction, note, s: score });
    });

    lastResults = { v: 1, t: sessionName, gm: gameTitle, g: goalText, pct: percent, r: shareRows };
    return lastResults;
}

async function calculateOptimization() {
    if (state.players.length === 0) { showToast('error', 'No Players', "Add players first!"); return; }
    if (state.factions.length < state.players.length) {
        showToast('error', 'Not Enough Factions', `You have ${state.factions.length} factions for ${state.players.length} players.`);
        return;
    }

    const mode = document.querySelector('input[name="opt-mode"]:checked').value;
    const result = findOptimalAssignment(state.players, state.factions, mode);

    if (!result.success) {
        showToast('error', 'Optimization Failed', "Could not find a valid assignment! Try removing some bans.");
        return;
    }

    const resultData = displayResults(result);

    // Write result to DB (closes the session; players will see results via realtime)
    if (sb && currentSessionId) {
        await sb.from('sessions').update({
            status: 'closed',
            result_json: resultData,
            updated_at: new Date().toISOString()
        }).eq('id', currentSessionId);
    }

    switchView('view-results');

    if (state.discord && state.discord.enabled && state.discord.url) {
        sendToDiscord(state.discord.url, result, state.players);
    }
}

function resetApp() {
    showConfirm(
        'Leave Session?',
        'This will return you to the home screen.',
        () => { goHome(); },
        'Go Home', 'danger'
    );
}


// --- Invite / Session Links ---
function openInviteModal() {
    if (state.factions.length === 0) { showToast('error', 'No Factions', 'Add factions before inviting players.'); return; }

    if (state.mode === 'anon-closed') {
        if (state.players.length === 0) { showToast('error', 'No Players', 'Add the player names first.'); return; }
        const names = state.players.map(p => p.name);
        const dupes = names.filter((n, i) => names.indexOf(n) !== i);
        if (dupes.length > 0) { showToast('error', 'Duplicate Names', `Rename players so each name is unique (e.g. "${dupes[0]}").`); return; }

        const payload = {
            v: 1, mode: 'anon-closed',
            f: state.factions, r: names,
            s: (state.sessionName || '').trim(), gm: (state.gameTitle || '').trim(),
            sid: currentSessionId || generateSessionId()
        };
        const base = location.origin + location.pathname;
        const link = `${base}#invite=${encodeData(payload)}`;
        get('invite-link-input').value = link;
    } else if (state.mode === 'anon-open') {
        const sid = currentSessionId || generateSessionId();
        const base = location.origin + location.pathname;
        get('invite-link-input').value = `${base}#join=${sid}`;
    } else if (state.mode === 'verified') {
        get('invite-link-input').value = 'Use "Send Invites" to email personal links to each player.';
    }

    get('modal-overlay').classList.add('active');
    get('invite-modal').classList.add('active');
    get('invite-link-input').focus();
    get('invite-link-input').select();
}

async function copyInviteLink() {
    const link = get('invite-link-input').value;
    const ok = await copyToClipboard(link);
    if (ok) showToast('success', 'Link Copied', 'Share it with your players.');
    else { get('invite-link-input').select(); showToast('info', 'Copy Manually', 'Press Ctrl/Cmd+C to copy.'); }
}


// --- Share Results ---
function openResultsShareModal() {
    if (!lastResults) { showToast('error', 'No Results', 'Run an optimization first.'); return; }
    const base = location.origin + location.pathname;
    const link = `${base}#results=${encodeData(lastResults)}`;
    get('results-link-input').value = link;
    get('modal-overlay').classList.add('active');
    get('results-share-modal').classList.add('active');
    get('results-link-input').focus();
    get('results-link-input').select();
}

async function copyResultsLink() {
    const link = get('results-link-input').value;
    const ok = await copyToClipboard(link);
    if (ok) showToast('success', 'Link Copied', 'Share it with your players.');
    else { get('results-link-input').select(); showToast('info', 'Copy Manually', 'Press Ctrl/Cmd+C to copy.'); }
}

function enterSharedResultsMode(payload) {
    document.body.classList.add('shared-mode');

    const container = get('results-container');
    container.innerHTML = '';
    get('total-score').textContent = `${payload.pct != null ? payload.pct : 0}%`;

    const parts = [];
    if (payload.t) parts.push(payload.t);
    if (payload.gm) parts.push(payload.gm);
    if (payload.g) parts.push(`Goal: ${payload.g}`);
    get('results-subtitle').textContent = parts.length ? parts.join(' · ') : 'Final assignments';

    (payload.r || []).forEach((row, index) => {
        container.appendChild(buildResultCard({ name: row.n, faction: row.f, note: row.note, score: row.s, index }));
    });

    switchView('view-results');
}


// --- Preset Management UI ---
let presetEditState = { originalName: null, factions: [] };

function openPresetModal() {
    get('modal-overlay').classList.add('active');
    get('preset-modal').classList.add('active');
    showPresetListView();
}

function showPresetListView() {
    const modal = get('preset-modal');
    modal.querySelector('.preset-edit-view').style.display = 'none';
    modal.querySelector('.preset-list-view').style.display = 'block';
    renderPresetList();
}

async function renderPresetList() {
    const container = get('preset-list');
    container.innerHTML = '';

    const presets = await getPresets();
    const names = Object.keys(presets).sort((a, b) => a.localeCompare(b));

    if (names.length === 0) {
        container.innerHTML = '<div class="empty-state">No presets yet</div>';
        return;
    }

    names.forEach(name => {
        const count = presets[name].length;
        const item = document.createElement('div');
        item.className = 'load-item';
        item.innerHTML = `<span class="session-name">${escapeHtml(name)}</span><span class="session-date">${count} faction${count === 1 ? '' : 's'}</span>`;

        const editBtn = document.createElement('button');
        editBtn.className = 'btn-sm';
        editBtn.textContent = 'Edit';
        editBtn.onclick = () => openPresetEditor(name);

        const delBtn = document.createElement('button');
        delBtn.className = 'btn-sm danger delete-btn';
        delBtn.title = 'Delete';
        delBtn.innerHTML = '&times;';
        delBtn.onclick = (e) => { e.stopPropagation(); deletePreset(name); };

        item.appendChild(editBtn);
        item.appendChild(delBtn);
        container.appendChild(item);
    });
}

async function openPresetEditor(name = null) {
    const presets = await getPresets();
    if (name && presets[name]) {
        presetEditState = { originalName: name, factions: [...presets[name]] };
        get('preset-edit-title').textContent = 'Edit Preset';
    } else {
        presetEditState = { originalName: null, factions: [] };
        get('preset-edit-title').textContent = 'New Preset';
    }

    get('preset-name-input').value = presetEditState.originalName || '';
    get('preset-faction-input').value = '';
    renderPresetFactionTags();

    const modal = get('preset-modal');
    modal.querySelector('.preset-list-view').style.display = 'none';
    modal.querySelector('.preset-edit-view').style.display = 'block';
    get('preset-name-input').focus();
}

function addPresetFaction() {
    const input = get('preset-faction-input');
    const name = input.value.trim();
    if (!name) return;
    if (presetEditState.factions.includes(name)) { showToast('error', 'Duplicate', 'That faction is already in this preset.'); return; }
    presetEditState.factions.push(name);
    input.value = '';
    renderPresetFactionTags();
    input.focus();
}

function removePresetFaction(name) {
    presetEditState.factions = presetEditState.factions.filter(f => f !== name);
    renderPresetFactionTags();
}

function renderPresetFactionTags() {
    const container = get('preset-faction-list');
    container.innerHTML = '';

    if (presetEditState.factions.length === 0) {
        container.innerHTML = '<div class="empty-state" style="padding: 1.5rem 1rem;">No factions yet</div>';
        return;
    }

    [...presetEditState.factions].sort((a, b) => a.localeCompare(b)).forEach(faction => {
        const tag = document.createElement('div');
        tag.className = 'tag faction-tag';
        const span = document.createElement('span');
        span.className = 'name';
        span.textContent = faction;
        const btn = document.createElement('button');
        btn.className = 'remove-btn';
        btn.innerHTML = '&times;';
        btn.onclick = () => removePresetFaction(faction);
        tag.appendChild(span);
        tag.appendChild(btn);
        container.appendChild(tag);
    });
}

async function savePreset() {
    const name = get('preset-name-input').value.trim();
    if (!name) { showToast('error', 'Missing Name', 'Please enter a preset name.'); return; }
    if (presetEditState.factions.length === 0) { showToast('error', 'No Factions', 'Add at least one faction.'); return; }

    const original = presetEditState.originalName;
    const presets = await getPresets();
    const overwritingDifferent = (name in presets) && name !== original;

    const doSave = async () => {
        if (!sb || !currentUser) {
            showToast('error', 'Not Signed In', 'Sign in to save presets.');
            return;
        }
        if (original && original !== name) {
            await sb.from('presets').delete().eq('organizer_id', currentUser.id).eq('name', original);
        }
        const { error } = await sb.from('presets').upsert(
            { organizer_id: currentUser.id, name, factions: [...presetEditState.factions] },
            { onConflict: 'organizer_id,name' }
        );
        if (error) { showToast('error', 'Error', 'Could not save preset.'); return; }
        await renderPresetOptions();
        showToast('success', 'Preset Saved', `"${name}" saved.`);
        showPresetListView();
    };

    if (overwritingDifferent) {
        showConfirm(`Overwrite Preset?`, `A preset named "${name}" already exists. Overwrite it?`, doSave, 'Overwrite', 'danger');
    } else {
        await doSave();
    }
}

async function deletePreset(name) {
    showConfirm(
        'Delete Preset?',
        `Delete the preset "${name}"? This cannot be undone.`,
        async () => {
            if (sb && currentUser) {
                await sb.from('presets').delete().eq('organizer_id', currentUser.id).eq('name', name);
            }
            const select = get('game-select');
            if (select.value === name) select.value = 'custom';
            await renderPresetOptions();
            renderPresetList();
            showToast('info', 'Deleted', `Preset "${name}" deleted.`);
        },
        'Delete', 'danger'
    );
}


// --- Wire guest.js dependencies (acyclic: guest.js never imports from script.js) ---
initGuest({ sb, state, showToast, switchView, subscribeToSession });


// --- Expose handlers to HTML onclick= attributes (required for ES module scope) ---
Object.assign(window, {
    // Utils
    handleEnter,
    // Auth & navigation
    signOut, goHome, resetApp, toggleTheme, openInfoModal, closeModals, nextStep, prevStep,
    // Session
    startNewSession, onSessionMetaInput, onModeChange, onOptModeChange, onMaxPlayersInput,
    // Factions
    addFaction, removeFaction, loadPreset, openPresetModal,
    // Players
    addPlayer, removePlayer, togglePlayerCard, togglePlayerLock, togglePlayerNoPreference,
    clearPlayerChoices, handleNameEdit, updatePlayerName,
    // Optimization & results
    randomizeAllPreferences, calculateOptimization, openResultsShareModal, copyResultsLink,
    // Invite
    openInviteModal, copyInviteLink,
    // Preset management
    openPresetEditor, addPresetFaction, removePresetFaction, savePreset, deletePreset, showPresetListView,
    // Guest handlers (imported from guest.js)
    onGuestNameChange, onGuestNoPreferenceChange, verifyOtp, joinOpenSession,
    submitPicks, resubmitPicks, copyMyPicks, resendOtp,
});


// --- Init ---
document.addEventListener('DOMContentLoaded', async () => {
    const guestInfo = parseGuestMode();

    if (guestInfo?.type === 'results') {
        try {
            const data = decodeData(guestInfo.data);
            if (data && Array.isArray(data.r)) { enterSharedResultsMode(data); return; }
        } catch { /* fall through */ }
    }

    if (guestInfo) {
        await enterGuestMode(guestInfo);
        return;
    }

    // Organizer flow
    await renderPresetOptions();
    await initAuth();

    get('discord-webhook').addEventListener('input', (e) => {
        state.discord.url = e.target.value.trim();
        syncSession();
    });
    get('send-to-discord').addEventListener('change', (e) => {
        state.discord.enabled = e.target.checked;
        syncSession();
    });

    get('auth-sign-in-btn').addEventListener('click', () => {
        const email = get('auth-email-input').value.trim();
        if (!email) return showToast('error', 'Missing Email', 'Please enter your email.');
        signIn(email);
    });
    get('auth-email-input').addEventListener('keypress', (e) => {
        if (e.key === 'Enter') { get('auth-sign-in-btn').click(); }
    });
});
