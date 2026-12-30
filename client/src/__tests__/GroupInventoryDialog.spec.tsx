import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { GroupInventoryDialog } from '@/components/GroupInventoryDialog';
import { defaultPicture, proposalConcerns, rememberGroup, unfinishedGroup } from '@/lib/groupInventory';
import { centerBox, cropStyle, scaleBox } from '@/lib/photoBox';
import { queryClient } from '@/lib/queryClient';

const box = { left: 0.2, top: 0.2, width: 0.2, height: 0.4 };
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
      proposalItem('p1', { name: 'Drill', components: ['charger', 'battery'], photoIds: ['photo-1', 'photo-2'], boxes: [box, null] }),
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
const open = (props: { batchId?: string; identify?: boolean } = {}) =>
  render(
    <QueryClientProvider client={queryClient}>
      <GroupInventoryDialog open onOpenChange={onOpenChange} {...props} />
    </QueryClientProvider>
  );
const openForItems = () => {
  open();
  fireEvent.click(screen.getByTestId('mode-items'));
};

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
    openForItems();
    pick([1, 2, 3, 4, 5].map((n) => image(`${n}.jpg`)));
    expect(screen.getAllByAltText(/Angle/)).toHaveLength(4);
    fireEvent.change(screen.getByTestId('input-group-location'), { target: { value: 'Garage' } });
    fireEvent.click(screen.getByTestId('button-find-items'));

    fireEvent.change(await screen.findByTestId('input-name-p1'), { target: { value: 'My drill' } });
    fireEvent.click(screen.getByTestId('part-p1-charger'));
    fireEvent.change(screen.getByTestId('input-part-p1'), { target: { value: '12 bits' } });
    fireEvent.blur(screen.getByTestId('input-part-p1'));
    expect(screen.getByText(/All 3 items are included/)).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('button-exclude-p3'));
    expect(screen.getByText(/2 of 3 items included/)).toBeInTheDocument();
    expect(calls.some((call) => call.key === SAVE)).toBe(false);
    expect(screen.getByTestId('button-group-save')).toHaveTextContent('Save 2 items');

    fireEvent.click(screen.getByTestId('button-group-save'));
    fireEvent.click(screen.getByTestId('button-group-save'));
    expect(await screen.findByTestId('text-group-saved')).toHaveTextContent('Saved to Garage › Blue bin');
    expect(screen.getByText('2 items saved')).toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('button-group-done'));
    expect(onOpenChange).toHaveBeenCalledWith(false);

    const form = calls.find((call) => call.key.endsWith('/batches'))!.body as FormData;
    expect(form.getAll('photos')).toHaveLength(4);
    expect(form.get('location')).toBe('Garage');
    const saves = calls.filter((call) => call.key === SAVE);
    expect(saves).toHaveLength(1);
    expect(JSON.parse(String(saves[0].body)).items).toEqual([
      { proposalId: 'p1', name: 'My drill', description: 'Synthetic.', category: 'Tools', contents: ['charger', '12 bits'], picture: { photoId: 'photo-1', box } },
      { proposalId: 'p2', name: 'Blue mug', description: 'Synthetic.', category: 'Tools', contents: [], picture: { photoId: 'photo-1', box: null } },
    ]);
    expect(localStorage.getItem('groupInventoryBatch')).toBeNull();
  });

  it('retries identification without uploading the photos again', async () => {
    let answer = json({ error: 'Could not list the items. Your photos are saved.' }, 502);
    const calls = mockFetch({ ...upload, [PROPOSE]: () => answer() });
    openForItems();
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
    open({ batchId: 'batch-1' });
    expect(await screen.findByTestId('concerns-p2')).toHaveTextContent('May be the same object as item 3');
    expect(calls.some((call) => call.key === PROPOSE)).toBe(false);
  });

  it('keeps a closed list so it can be resumed', async () => {
    mockFetch({ ...upload, [PROPOSE]: json(group()) });
    openForItems();
    pick([image('1.jpg')]);
    fireEvent.click(screen.getByTestId('button-find-items'));
    await screen.findByTestId('proposal-p1');
    fireEvent.change(screen.getByTestId('input-name-p1'), { target: { value: 'My drill' } });
    fireEvent.click(screen.getByText('Close'));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(unfinishedGroup()).toBe('batch-1');
    // The next capture starts fresh
    expect(screen.getByTestId('mode-collection')).toHaveAttribute('aria-checked', 'true');
    cleanup();

    // Resuming keeps the correction
    mockFetch({ 'GET /api/capture-batches/batch-1/group': json(group()) });
    open({ batchId: 'batch-1' });
    expect(await screen.findByTestId('input-name-p1')).toHaveValue('My drill');
  });

  it('lets the owner pick another photo, move the box, or use the whole photo', async () => {
    localStorage.setItem('groupInventoryBatch', 'batch-1');
    const calls = mockFetch({ 'GET /api/capture-batches/batch-1/group': json(group()), [SAVE]: json({ items: [{ id: 'a' }] }, 201) });
    open({ batchId: 'batch-1' });
    fireEvent.click(await screen.findByTestId('button-picture-p1'));
    fireEvent.click(screen.getByTestId('button-angle-p1-2'));
    expect(screen.getByTestId('button-whole-p1')).toBeDisabled();
    const frame = screen.getByTestId('button-point-p1');
    frame.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 100 }) as DOMRect;
    fireEvent.click(frame, { clientX: 100, clientY: 50 });
    expect(screen.getByTestId('button-whole-p1')).toBeEnabled();
    fireEvent.click(screen.getByTestId('button-picture-p2'));
    fireEvent.click(screen.getByTestId('button-group-save'));
    await screen.findByTestId('text-group-saved');
    const { items } = JSON.parse(String(calls.find((call) => call.key === SAVE)!.body));
    expect(items[0].picture).toEqual({ photoId: 'photo-2', box: { left: 0.35, top: 0.35, width: 0.3, height: 0.3 } });
  });

  it('forgets a group that was already saved', async () => {
    localStorage.setItem('groupInventoryBatch', 'batch-1');
    mockFetch({ 'GET /api/capture-batches/batch-1/group': json(group({ savedItems: [{ id: 'a' }] })) });
    open({ batchId: 'batch-1' });
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(unfinishedGroup()).toBeNull();
  });

  it('saves a collection by default, with one request and no AI', async () => {
    const calls = mockFetch({ 'POST /api/collections': json({ id: 'c1', location: 'Garage', container: null }, 201) });
    open();
    expect(screen.getByTestId('button-save-collection')).toBeDisabled();
    pick([1, 2, 3, 4].map((n) => image(`${n}.jpg`)));
    expect(screen.getByTestId('button-save-collection')).toHaveTextContent('Add a location to save');
    fireEvent.change(screen.getByTestId('input-group-location'), { target: { value: ' Garage ' } });
    fireEvent.change(screen.getByTestId('input-group-description'), { target: { value: 'Paint' } });
    fireEvent.click(screen.getByTestId('button-save-collection'));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));

    const posts = calls.filter((call) => call.key.startsWith('POST'));
    expect(posts.map((call) => call.key)).toEqual(['POST /api/collections']);
    const form = posts[0].body as FormData;
    expect((form.getAll('photos') as File[]).map((file) => file.name)).toEqual(['1.jpg', '2.jpg', '3.jpg', '4.jpg']);
    expect([form.get('location'), form.get('description'), form.get('container')]).toEqual(['Garage', 'Paint', null]);
    expect(unfinishedGroup()).toBeNull();
  });

  it('keeps the photos and text when a collection could not be saved', async () => {
    mockFetch({ 'POST /api/collections': json({ error: 'No' }, 500) });
    open();
    pick([image('1.jpg')]);
    fireEvent.change(screen.getByTestId('input-group-location'), { target: { value: 'Garage' } });
    fireEvent.click(screen.getByTestId('button-save-collection'));
    await waitFor(() => expect(screen.getByTestId('button-save-collection')).toBeEnabled());
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.getAllByAltText(/Angle/)).toHaveLength(1);
    expect(screen.getByTestId('input-group-location')).toHaveValue('Garage');
  });

  it('identifies a saved collection from its own photos, without an upload', async () => {
    const calls = mockFetch({
      'GET /api/capture-batches/batch-1/group': json(group({ proposal: null })),
      [PROPOSE]: json(group()),
    });
    open({ batchId: 'batch-1', identify: true });
    await screen.findByTestId('proposal-p1');
    expect(calls.filter((call) => call.key.startsWith('POST')).map((call) => call.key)).toEqual([PROPOSE]);
    expect(screen.queryByTestId('button-group-restart')).toBeNull();
    // The collection itself is where this resumes
    expect(unfinishedGroup()).toBeNull();
  });

  it('remembers more than one unfinished group', () => {
    rememberGroup('a');
    rememberGroup('b');
    expect(unfinishedGroup()).toBe('b');
  });
});

describe('item pictures', () => {
  it('prefers the clearest photo with a box, and the whole photo for older proposals', () => {
    expect(defaultPicture(proposalItem('p1', { photoIds: ['a', 'b'], boxes: [null, box] }))).toEqual({ photoId: 'b', box });
    expect(defaultPicture(proposalItem('p1', { photoIds: ['a', 'b'] }))).toEqual({ photoId: 'a', box: null });
  });

  it('fills a square with the box and a margin, without leaving the photo', () => {
    // 200x200 px box in a 1000x500 photo: a 232 px square
    const style = cropStyle({ left: 0.4, top: 0.3, width: 0.2, height: 0.4 }, 1000, 500);
    expect(parseFloat(String(style.width))).toBeCloseTo((1000 / 232) * 100);
    expect(parseFloat(String(style.left))).toBeCloseTo((-384 / 232) * 100);
    expect(parseFloat(String(style.top))).toBeCloseTo((-134 / 232) * 100);
    expect(parseFloat(String(cropStyle({ left: 0, top: 0, width: 0.2, height: 0.4 }, 1000, 500).left))).toBeCloseTo(0);
  });

  it('keeps moved and resized boxes inside the photo', () => {
    expect(centerBox(box, 1, 0)).toEqual({ left: 0.8, top: 0, width: 0.2, height: 0.4 });
    expect(scaleBox({ left: 0, top: 0, width: 0.9, height: 0.9 }, 2)).toEqual({ left: 0, top: 0, width: 1, height: 1 });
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
