// The entry point wires these UI and session commands before installing listeners.
// Feature modules import only the callbacks they need, without importing the entry point.
export let render, scheduleRender, renderTopbar, openSettingsModal, refreshOpenSettingsBody, openModal, toast;
export let api, refresh, loadCurrent, scheduleRoomRead, scheduleRefresh, syncActiveView, setProtocol;
export let act, closeFloatingMenus, selectRoom;

export function connectApp(commands) {
  ({
    render, scheduleRender, renderTopbar, openSettingsModal, refreshOpenSettingsBody, openModal, toast,
    api, refresh, loadCurrent, scheduleRoomRead, scheduleRefresh, syncActiveView, setProtocol,
    act, closeFloatingMenus, selectRoom,
  } = commands);
}
