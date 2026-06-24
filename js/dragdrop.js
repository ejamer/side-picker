// Drag-and-drop for sortable faction preference lists (mouse + touch).

const touchDragState = {
    item: null, ghost: null, offsetX: 0, offsetY: 0,
    allLists: null, player: null, lastTargetList: null,
    lastAfterElement: null, rafId: null, lastTouch: null, onSave: null
};

export function setupDragAndDrop(list1, list2, list3, playerObj, onSave) {
    const lists = [list1, list2, list3];

    lists.forEach(list => {
        list.addEventListener('dragstart', e => { e.target.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; });
        list.addEventListener('dragend', e => { e.target.classList.remove('dragging'); updatePlayerStateFromDOM(playerObj, list1, list2, list3, onSave); });
        list.addEventListener('dragover', e => {
            e.preventDefault();
            const afterElement = getDragAfterElement(list, e.clientY);
            const draggable = document.querySelector('.dragging');
            if (afterElement == null) list.appendChild(draggable);
            else list.insertBefore(draggable, afterElement);
        });
        setupTouchDrag(list, lists, playerObj, onSave);
    });
}

function setupTouchDrag(list, allLists, playerObj, onSave) {
    list.addEventListener('touchstart', e => {
        const li = e.target.closest('li');
        if (!li || touchDragState.item) return;
        e.preventDefault();
        const touch = e.touches[0];
        if (!touch) return;
        startTouchDrag(li, allLists, playerObj, onSave, touch);
    }, { passive: false });
}

function startTouchDrag(li, allLists, playerObj, onSave, touch) {
    cleanupTouchDrag();
    touchDragState.item = li;
    touchDragState.allLists = allLists;
    touchDragState.player = playerObj;
    touchDragState.onSave = onSave;
    touchDragState.lastTouch = touch;
    li.classList.add('dragging');

    const rect = li.getBoundingClientRect();
    const ghost = li.cloneNode(true);
    ghost.classList.add('drag-ghost');
    Object.assign(ghost.style, {
        position: 'fixed', left: '0px', top: '0px', width: `${rect.width}px`,
        height: `${rect.height}px`, zIndex: '10000', opacity: '0.9', pointerEvents: 'none',
        background: '#3b82f6', transform: `translate3d(${rect.left}px, ${rect.top}px, 0) scale(1.05)`,
        transformOrigin: 'top left', boxShadow: '0 10px 20px rgba(0,0,0,0.3)', willChange: 'transform'
    });
    document.body.appendChild(ghost);
    touchDragState.ghost = ghost;
    touchDragState.offsetX = touch.clientX - rect.left;
    touchDragState.offsetY = touch.clientY - rect.top;

    document.addEventListener('touchmove', onTouchMove, { passive: false });
    document.addEventListener('touchend', onTouchEnd, { passive: false });
    document.addEventListener('touchcancel', onTouchEnd, { passive: false });
}

function onTouchMove(e) {
    if (!touchDragState.item || !touchDragState.ghost) return;
    const touch = e.touches[0];
    if (!touch) return;
    e.preventDefault();
    touchDragState.lastTouch = touch;
    if (touchDragState.rafId) return;
    touchDragState.rafId = requestAnimationFrame(updateTouchDragPosition);
}

function updateTouchDragPosition() {
    touchDragState.rafId = null;
    const touch = touchDragState.lastTouch;
    if (!touch || !touchDragState.item || !touchDragState.ghost) return;

    const x = touch.clientX - touchDragState.offsetX;
    const y = touch.clientY - touchDragState.offsetY;
    touchDragState.ghost.style.transform = `translate3d(${x}px, ${y}px, 0) scale(1.05)`;

    const target = document.elementFromPoint(touch.clientX, touch.clientY);
    if (!target) return;
    const targetList = target.closest('.sortable-list');
    if (!targetList || !touchDragState.allLists.includes(targetList)) return;

    const afterElement = getDragAfterElement(targetList, touch.clientY);
    if (targetList === touchDragState.lastTargetList && afterElement === touchDragState.lastAfterElement) return;

    if (afterElement == null) targetList.appendChild(touchDragState.item);
    else if (afterElement !== touchDragState.item) targetList.insertBefore(touchDragState.item, afterElement);

    touchDragState.lastTargetList = targetList;
    touchDragState.lastAfterElement = afterElement;
}

function onTouchEnd() { cleanupTouchDrag(); }

function cleanupTouchDrag() {
    if (touchDragState.rafId) { cancelAnimationFrame(touchDragState.rafId); touchDragState.rafId = null; }
    if (touchDragState.item) touchDragState.item.classList.remove('dragging');
    if (touchDragState.ghost) touchDragState.ghost.remove();
    document.querySelectorAll('.drag-ghost').forEach(el => el.remove());

    if (touchDragState.player && touchDragState.allLists) {
        const [l1, l2, l3] = touchDragState.allLists;
        updatePlayerStateFromDOM(touchDragState.player, l1, l2, l3, touchDragState.onSave);
    }

    Object.assign(touchDragState, { item: null, ghost: null, allLists: null, player: null, lastTargetList: null, lastAfterElement: null, lastTouch: null, onSave: null });
    document.removeEventListener('touchmove', onTouchMove);
    document.removeEventListener('touchend', onTouchEnd);
    document.removeEventListener('touchcancel', onTouchEnd);
}

function getDragAfterElement(container, y) {
    return [...container.querySelectorAll('li:not(.dragging)')].reduce((closest, child) => {
        const box = child.getBoundingClientRect();
        const offset = y - box.top - box.height / 2;
        return (offset < 0 && offset > closest.offset) ? { offset, element: child } : closest;
    }, { offset: Number.NEGATIVE_INFINITY }).element;
}

export function updatePlayerStateFromDOM(player, availableList, prefList, banList, onSave) {
    player.preferences = [...prefList.querySelectorAll('li')].map(li => li.textContent);
    player.bans = [...banList.querySelectorAll('li')].map(li => li.textContent);
    if (onSave) onSave(player);
}

export function refreshListsForCard(player, availableList, prefList, banList, factions) {
    availableList.innerHTML = '';
    prefList.innerHTML = '';
    banList.innerHTML = '';

    const createLi = (name) => {
        const li = document.createElement('li');
        li.textContent = name;
        li.draggable = true;
        return li;
    };

    player.preferences.forEach(f => { if (factions.includes(f)) prefList.appendChild(createLi(f)); });
    player.bans.forEach(f => { if (factions.includes(f)) banList.appendChild(createLi(f)); });
    factions.forEach(f => {
        if (!player.preferences.includes(f) && !player.bans.includes(f)) availableList.appendChild(createLi(f));
    });
}
