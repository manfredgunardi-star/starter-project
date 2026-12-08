// @vitest-environment jsdom
import { renderHook, act } from '@testing-library/react';
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';

// Firestore tiruan yang meniru dua sifat asli yang memicu bug:
// 1. rules menolak listener tanpa login (kecuali settings/app);
// 2. listener yang ditolak mati permanen — login sesudahnya tidak menghidupkannya lagi.
const fake = vi.hoisted(() => ({ signedIn: false, data: {}, listeners: [] }));

vi.mock('firebase/firestore', () => {
  const snapshotOf = (path) => {
    const value = fake.data[path];
    return path.includes('/')
      ? { exists: () => value !== undefined, data: () => value }
      : { docs: (value || []).map((row) => ({ id: row.id, data: () => row })) };
  };
  return {
    collection: (_db, name) => name,
    doc: (_db, name, id) => `${name}/${id}`,
    onSnapshot: (path, onNext, onError) => {
      if (!fake.signedIn && path !== 'settings/app') {
        onError(new Error(`permission-denied: ${path}`));
        return () => {};
      }
      const listener = { path, emit: () => onNext(snapshotOf(path)) };
      fake.listeners.push(listener);
      listener.emit();
      return () => { fake.listeners = fake.listeners.filter((l) => l !== listener); };
    },
    setDoc: vi.fn(),
    writeBatch: vi.fn(),
  };
});
vi.mock('firebase/auth', () => ({ signOut: vi.fn() }));
vi.mock('../../config/firebase-config.js', () => ({ auth: {}, db: {}, ensureAuthed: vi.fn(), createUserWithRoleFn: vi.fn() }));
vi.mock('../../firestoreService.js', () => ({
  sanitizeForFirestore: (x) => x,
  upsertItemToFirestore: vi.fn(),
  softDeleteItemInFirestore: vi.fn(),
}));

import { useMasterData } from '../useMasterData.js';
import { useSettings } from '../useSettings.js';
import { useUsers } from '../useUsers.js';

const budi = { id: 'uid-budi', role: 'admin_sj' };
const sari = { id: 'uid-sari', role: 'admin_sj' };
const activePaths = () => fake.listeners.map((l) => l.path).sort();

const renderAs = (hook) => {
  const view = renderHook(({ currentUser }) => hook({ currentUser }), {
    initialProps: { currentUser: null },
  });
  const setUser = (currentUser) => {
    fake.signedIn = Boolean(currentUser);
    view.rerender({ currentUser });
  };
  return { ...view, setUser };
};

beforeEach(() => {
  fake.signedIn = false;
  fake.listeners = [];
  fake.data = {
    trucks: [{ id: 'T1' }, { id: 'T2', isActive: false }],
    supir: [{ id: 'S1' }],
    rute: [{ id: 'R1' }],
    material: [{ id: 'M1' }],
    tarif_rute: [{ id: 'TR1' }],
    users: [{ id: 'U1' }, { id: 'U2', deletedAt: '2026-01-01' }],
    'settings/app': { companyName: 'PT Uji' },
    'settings/forceLogout': { enabled: false, reason: 'awal' },
  };
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => { vi.restoreAllMocks(); });

describe('useMasterData saat login dari halaman yang sudah terbuka', () => {
  it('mengisi semua daftar master setelah login, tanpa muat ulang halaman', () => {
    const { result, setUser } = renderAs(useMasterData);
    setUser(budi);

    const ids = (list) => list.map((x) => x.id);
    expect(ids(result.current.truckList)).toEqual(['T1']);
    expect(ids(result.current.truckListAll)).toEqual(['T1', 'T2']);
    expect(ids(result.current.supirList)).toEqual(['S1']);
    expect(ids(result.current.ruteList)).toEqual(['R1']);
    expect(ids(result.current.materialList)).toEqual(['M1']);
    expect(ids(result.current.tarifRuteList)).toEqual(['TR1']);
  });

  it('tidak memasang listener yang pasti ditolak sebelum login', () => {
    renderAs(useMasterData);
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('melepas listener saat logout dan memasang lagi satu set untuk user berikutnya', () => {
    const { result, setUser } = renderAs(useMasterData);
    setUser(budi);
    setUser(null);
    expect(activePaths()).toEqual([]);

    fake.data.trucks = [{ id: 'T9' }];
    setUser(sari);
    expect(activePaths()).toEqual(['material', 'rute', 'supir', 'tarif_rute', 'trucks']);
    expect(result.current.truckList.map((x) => x.id)).toEqual(['T9']);
  });
});

describe('useSettings saat login dari halaman yang sudah terbuka', () => {
  it('membaca settings/app sebelum login (dipakai halaman login)', () => {
    const { result } = renderAs(useSettings);
    expect(result.current.appSettings.companyName).toBe('PT Uji');
  });

  it('menerima jadwal logout paksa yang dibuat setelah user login', () => {
    const { result, setUser } = renderAs(useSettings);
    setUser(budi);
    expect(result.current.forceLogoutConfig).toMatchObject({ reason: 'awal' });

    fake.data['settings/forceLogout'] = {
      enabled: true,
      reason: 'pemeliharaan',
      scheduledAt: new Date(Date.now() + 10 * 60_000).toISOString(),
    };
    act(() => fake.listeners.filter((l) => l.path === 'settings/forceLogout').forEach((l) => l.emit()));
    expect(result.current.forceLogoutBanner).toMatchObject({ reason: 'pemeliharaan' });
  });
});

describe('useUsers saat login dari halaman yang sudah terbuka', () => {
  it('mengisi daftar user setelah login, tanpa listener yang ditolak sebelumnya', () => {
    const { result, setUser } = renderAs(useUsers);
    expect(console.warn).not.toHaveBeenCalled();

    setUser(budi);
    expect(result.current.usersList.map((x) => x.id)).toEqual(['U1']);
  });

  it('melepas listener saat logout', () => {
    const { setUser } = renderAs(useUsers);
    setUser(budi);
    expect(activePaths()).toEqual(['users']);
    setUser(null);
    expect(activePaths()).toEqual([]);
  });
});
