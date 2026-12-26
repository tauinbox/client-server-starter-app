import { TestBed } from '@angular/core/testing';
import { of, Subject } from 'rxjs';
import { RunningWritesService } from './running-writes.service';

describe('RunningWritesService', () => {
  const setup = () => ({
    writes: TestBed.inject(RunningWritesService),
    seen: vi.fn()
  });

  it('starts a read at once when no write runs', () => {
    const { writes, seen } = setup();

    writes.after(of('read')).subscribe(seen);

    expect(seen).toHaveBeenCalledExactlyOnceWith('read');
  });

  it('starts a read after the last of two writes', () => {
    const { writes, seen } = setup();
    const first = new Subject<string>();
    const second = new Subject<string>();

    writes.run(first).subscribe();
    writes.run(second).subscribe();
    writes.after(of('read')).subscribe(seen);
    first.next('done');

    expect(seen).not.toHaveBeenCalled();

    second.next('done');

    expect(seen).toHaveBeenCalledExactlyOnceWith('read');
  });

  it('starts a read after a write that failed', () => {
    const { writes, seen } = setup();
    const write = new Subject<string>();
    const failed = vi.fn();

    writes.run(write).subscribe({ error: failed });
    writes.after(of('read')).subscribe(seen);
    write.error('refused');

    expect(failed).toHaveBeenCalledExactlyOnceWith('refused');
    expect(seen).toHaveBeenCalledExactlyOnceWith('read');
  });

  it('never starts a read that was cancelled while it waited', () => {
    const { writes, seen } = setup();
    const write = new Subject<string>();

    writes.run(write).subscribe();
    writes.after(of('read')).subscribe(seen).unsubscribe();
    write.next('done');

    expect(seen).not.toHaveBeenCalled();
  });
});
