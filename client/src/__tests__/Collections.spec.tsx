import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import type { Collection } from '@shared/schema';
import { Collections } from '@/components/Collections';
import { inPlace, matchesCollection, places, recentLocations } from '@/lib/collections';
import { queryClient } from '@/lib/queryClient';

const collection = (id: string, extra: Partial<Collection> = {}) => ({
  id, location: 'Lake Street / Living room / Bookcase / Shelf 1', container: null, description: null, savedAt: '2026-12-30T00:00:00.000Z',
  photos: ['a', 'b'].map((name) => ({ id: `${id}-${name}`, objectPath: `/objects/photos/${id}-${name}.jpg` })), items: [], identification: 'none', ...extra,
}) as Collection;
const all = [
  collection('one', { container: 'BIN-014', description: 'Travel books' }),
  collection('two', { location: 'Lake Street / Garage / Shelf 10', description: 'Paint' }),
  collection('three', { location: 'lake street / Living room / Bookcase / Shelf 2' }),
];
const find = (query: string) => all.filter((entry) => matchesCollection(entry, query)).map((entry) => entry.id);

describe('finding collections', () => {
  it('searches location, description and container by words in any order', () => {
    expect(find('')).toEqual(['one', 'two', 'three']);
    expect(find('living SHELF')).toEqual(['one', 'three']);
    expect(find('paint garage')).toEqual(['two']);
    expect(find('attic')).toEqual([]);
  });

  it('tells Shelf 1 from Shelf 10, and accepts container IDs typed loosely', () => {
    expect(find('shelf 1')).toEqual(['one']);
    expect(find('BIN-014')).toEqual(['one']);
    expect(find('bin014')).toEqual(['one']);
    expect(find('14')).toEqual(['one']);
  });

  it('browses by any surrounding place, ignoring case', () => {
    expect(places(all)).toEqual([
      'Lake Street', 'Lake Street / Garage', 'Lake Street / Garage / Shelf 10', 'Lake Street / Living room',
      'Lake Street / Living room / Bookcase', 'Lake Street / Living room / Bookcase / Shelf 1', 'lake street / Living room / Bookcase / Shelf 2',
    ]);
    expect(all.filter((entry) => inPlace(entry, 'Lake Street / Living room')).map((entry) => entry.id)).toEqual(['one', 'three']);
    expect(recentLocations(all, 2)).toEqual([all[0].location, all[1].location]);
  });
});

describe('Collections', () => {
  beforeEach(() => queryClient.clear());
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });
  const show = (collections: Collection[]) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(collections), { status: 200 })));
    render(<QueryClientProvider client={queryClient}><Collections /></QueryClientProvider>);
  };

  it('opens a collection and steps through its photos', async () => {
    show(all);
    fireEvent.click(await screen.findByTestId('collection-one'));
    expect(screen.getAllByAltText(/^View/).map((view) => view.getAttribute('src'))).toEqual(['/objects/photos/one-a.jpg', '/objects/photos/one-b.jpg']);
    expect(screen.getByTestId('button-previous-view')).toBeDisabled();
    fireEvent.click(screen.getByTestId('button-next-view'));
    expect(screen.getByTestId('text-gallery-position')).toHaveTextContent('2 of 2');
    expect(screen.getByTestId('button-next-view')).toBeDisabled();
  });

  it('lists identified items instead of offering to identify again', async () => {
    show([collection('one', { items: [{ id: 'i', name: 'Atlas' }], identification: 'saved' })]);
    fireEvent.click(await screen.findByTestId('collection-one'));
    expect(screen.getByTestId('collection-items')).toHaveTextContent('Atlas');
    expect(screen.queryByTestId('button-identify-collection')).toBeNull();
  });
});
