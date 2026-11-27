import type { DeviceRole } from './types/signaling';
import { LobbyView } from './ui/LobbyView';
import { CameraBeaconApp } from './camera/CameraBeaconApp';
import { ARViewerApp } from './xr/ARViewerApp';

function bootstrap(): void {
  const root = document.getElementById('root');
  if (!root) return;

  const params = new URLSearchParams(window.location.search);
  const rawRoom = params.get('room')?.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '') ?? '';
  const rawRole = params.get('role');
  const initialRole: DeviceRole = rawRole === 'viewer' ? 'viewer' : 'camera';
  const rawName = params.get('name')?.trim() ?? '';

  let activeCamera: CameraBeaconApp | null = null;
  let activeViewer: ARViewerApp | null = null;

  const showLobby = (prefill?: { roomId?: string; role?: DeviceRole; name?: string }) => {
    activeCamera?.dispose();
    activeCamera = null;
    activeViewer = null;

    new LobbyView(
      root,
      {
        roomId: prefill?.roomId ?? rawRoom,
        role: prefill?.role ?? initialRole,
        name: prefill?.name ?? rawName,
      },
      ({ roomId, name, role, motionPermissionPromise }) => {
        const nextUrl = new URL(window.location.href);
        nextUrl.searchParams.set('room', roomId);
        nextUrl.searchParams.set('role', role);
        window.history.replaceState(null, '', nextUrl.toString());

        if (role === 'camera') {
          activeCamera = new CameraBeaconApp(root, {
            roomId,
            name,
            onLeave: () => {
              window.history.replaceState(null, '', window.location.pathname);
              showLobby({ roomId, role: 'camera', name });
            },
          });
        } else {
          activeViewer = new ARViewerApp(root, {
            roomId,
            name,
            motionPermissionPromise,
            onLeave: () => {
              activeViewer = null;
            },
          });
        }
      },
    );
  };

  showLobby();
}

document.addEventListener('DOMContentLoaded', bootstrap);
