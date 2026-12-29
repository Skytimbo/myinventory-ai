import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { GroupInventoryDialog } from '@/components/GroupInventoryDialog';
import { proposalConcerns } from '@/lib/groupInventory';
import { queryClient } from '@/lib/queryClient';

const proposalItem = (id: string, extra: Record<string, unknown> = {}) => ({
  id, name: `Thing ${id}`, description: 'Synthetic.', category: 'Tools', tags: [], confidence: 0.9, notes: null,
  alternatives: [], position: null, photoIds: ['photo-1'], partiallyVisible: false, components: [], possiblySameAs: [], ...extra,
});
const photo = (id: string) => ({ id, objectPath: `/objects/photos/${id}.jpg` });
const group = (extra: Record<string, unknown> = {}) => ({
  batchId: 'batch-1',
  context: { location: 'Garage', container: 'Blue bin' },
  photos: [photo('photo-1'), photo('photo-2')],
  proposal: {
    items: [
      proposalItem('p1', { name: 'Drill', components: ['charger', 'battery'] }),
      proposalItem('p2', { name: 'Blue mug', possiblySameAs: ['p3'] }),
      proposalItem('p3', { name: 'Blue mug', possiblySameAs: ['p2'] }),
    ],
    notes: null, model: 'gpt-6.1-terra', promptVersion: 'identify-group-v1', analyzedAt: '2026-12-29T00:00:00.000Z',
  },
  savedItems: [],
  ...extra,
});

type Handler = () => Response;
function mockFetch(handlers: Record<string, Handler>) {
  const calls: Array<{ key: string; body: unknown }> = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${url}`;
    calls.push({ key, body: init?.body });
    return handlers[key]?.() ?? new Response('[]', { status: 200 });
  }));
  return calls;
}
const json = (body: unknown, status = 200) => () => new Response(JSON.stringify(body), { status });
const upload = {
  'POST /api/capture-sessions': json({ id: 'session-1' }, 201),
  'POST /api/capture-sessions/session-1/batches': json({ batch: { id: 'batch-1', context: {} }, photos: [photo('photo-1')] }, 201),
};
const PROPOSE = 'POST /api/capture-batches/batch-1/group-proposal';
const SAVE = 'POST /api/capture-batches/batch-1/group-items';
const image = (name: string) => new File(['x'], name, { type: 'image/jpeg' });
const pick = (files: File[]) => fireEvent.change(screen.getByTestId('input-group-files'), { target: { files } });

const onOpenChange = vi.fn();
const open = () =>
  render(
    <QueryClientProvider client={queryClient}>
      <GroupInventoryDialog open onOpenChange={onOpenChange} />
    </QueryClientProvider>
  );

describe('GroupInventoryDialog', () => {
  beforeEach(() => {
    queryClient.clear();
    localStorage.clear();
    onOpenChange.mockClear();
    URL.createObjectURL = vi.fn(() => `blob:${Math.random()}`);
    URL.revokeObjectURL = vi.fn();
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('photographs, reviews, and saves only what the owner confirmed', async () => {
    const calls = mockFetch({ ...upload, [PROPOSE]: json(group()), [SAVE]: json({ items: [{ id: 'a' }, { id: 'b' }] }, 201) });
    open();
    pick([1, 2, 3, 4, 5].map((n) => image(`${n}.jpg`)));
    expect(screen.getAllByAltText(/Angle/)).toHaveLength(4);
    fireEvent.change(screen.getByTestId('input-group-location'), { target: { value: 'Garage' } });
    fireEvent.click(screen.getByTestId('button-find-items'));

    fireEvent.change(await screen.findByTestId('input-name-p1'), { target: { value: 'My drill' } });
    fireEvent.click(screen.getByTestId('part-p1-charger'));
    fireEvent.change(screen.getByTestId('input-part-p1'), { target: { value: '12 bits' } });
    fireEvent.blur(screen.getByTestId('input-part-p1'));
    fireEvent.click(screen.getByTestId('button-exclude-p3'));
    fireEvent.click(screen.getByTestId('button-review-done'));
    expect(calls.some((call) => call.key === SAVE)).toBe(false);
    expect(screen.getByTestId('summary-group')).toHaveTextContent('Garage › Blue bin');
    expect(screen.getByTestId('summary-group')).toHaveTextContent('1 left out');

    fireEvent.click(screen.getByTestId('button-group-save'));
    fireEvent.click(screen.getByTestId('button-group-save'));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));

    const form = calls.find((call) => call.key.endsWith('/batches'))!.body as FormData;
    expect(form.getAll('photos')).toHaveLength(4);
    expect(form.get('location')).toBe('Garage');
    const saves = calls.filter((call) => call.key === SAVE);
    expect(saves).toHaveLength(1);
    expect(JSON.parse(String(saves[0].body)).items).toEqual([
      { proposalId: 'p1', name: 'My drill', description: 'Synthetic.', category: 'Tools', contents: ['charger', '12 bits'] },
      { proposalId: 'p2', name: 'Blue mug', description: 'Synthetic.', category: 'Tools', contents: [] },
    ]);
    expect(localStorage.getItem('groupInventoryBatch')).toBeNull();
  });

  it('retries identification without uploading the photos again', async () => {
    let answer = json({ error: 'Could not list the items. Your photos are saved.' }, 502);
    const calls = mockFetch({ ...upload, [PROPOSE]: () => answer() });
    open();
    pick([image('1.jpg')]);
    fireEvent.click(screen.getByTestId('button-find-items'));
    await waitFor(() => expect(screen.getByTestId('button-find-items')).toHaveTextContent('Try again'));

    answer = json(group());
    fireEvent.click(screen.getByTestId('button-find-items'));
    await screen.findByTestId('proposal-p1');
    expect(calls.filter((call) => call.key.endsWith('/batches'))).toHaveLength(1);
  });

  it('resumes an unfinished group after a reload without running AI', async () => {
    localStorage.setItem('groupInventoryBatch', 'batch-1');
    const calls = mockFetch({ 'GET /api/capture-batches/batch-1/group': json(group()) });
    open();
    expect(await screen.findByTestId('concerns-p2')).toHaveTextContent('May be the same object as item 3');
    expect(calls.some((call) => call.key === PROPOSE)).toBe(false);
  });

  it('forgets a group that was already saved', async () => {
    localStorage.setItem('groupInventoryBatch', 'batch-1');
    mockFetch({ 'GET /api/capture-batches/batch-1/group': json(group({ savedItems: [{ id: 'a' }] })) });
    open();
    await waitFor(() => expect(localStorage.getItem('groupInventoryBatch')).toBeNull());
    expect(screen.getByTestId('button-group-camera')).toBeInTheDocument();
  });
});

describe('proposalConcerns', () => {
  it('explains each reason to look twice, and nothing when there is none', () => {
    const sure = proposalItem('p1');
    const unsure = proposalItem('p2', { partiallyVisible: true, confidence: 0.3, notes: 'One end shows.', alternatives: ['Rope'] });
    expect(proposalConcerns(sure, [sure, unsure])).toEqual([]);
    expect(proposalConcerns(unsure, [sure, unsure])).toEqual([
      'Only partly visible.', 'AI is unsure what this is.', 'One end shows.', 'Could also be: Rope.',
    ]);
  });
});
