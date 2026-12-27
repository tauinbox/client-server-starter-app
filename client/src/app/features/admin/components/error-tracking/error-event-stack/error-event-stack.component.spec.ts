import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import type { ErrorEventResponse, ErrorStackFrame } from '@app/shared/types';
import { TranslocoTestingModuleWithLangs } from '../../../../../../test-utils/transloco-testing';
import { ErrorIssueStore } from '../../../store/error-issue.store';
import { ErrorEventStackComponent } from './error-event-stack.component';

const FRAME: ErrorStackFrame = {
  function: 'buildMatrix',
  file: 'src/app/x.ts',
  line: 2,
  column: 1,
  inApp: true
};

const MAPPED: ErrorStackFrame = {
  ...FRAME,
  source: { firstLine: 1, lines: ['a', 'b', 'c'] }
};

function eventWith(frame: ErrorStackFrame): ErrorEventResponse {
  return {
    id: 'event-1',
    issueId: 'issue-1',
    createdAt: '2026-12-15T10:27:41.000Z',
    release: '7ed4e7a',
    requestId: null,
    userId: null,
    payload: { message: 'boom', frames: [frame] }
  };
}

describe('ErrorEventStackComponent', () => {
  const event = signal<ErrorEventResponse | null>(null);

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [ErrorEventStackComponent, TranslocoTestingModuleWithLangs],
      providers: [
        {
          provide: ErrorIssueStore,
          useValue: {
            event,
            eventLoading: signal(false),
            eventFailed: signal(false),
            issue: signal(null)
          }
        }
      ]
    });
  });

  async function note(): Promise<string | undefined> {
    const fixture = TestBed.createComponent(ErrorEventStackComponent);

    await fixture.whenStable();

    const element: HTMLElement = fixture.nativeElement;

    return element.querySelector('.source-map-note')?.textContent?.trim();
  }

  it('names the release of the source map that gave the frames', async () => {
    event.set(eventWith(MAPPED));

    expect(await note()).toBe(
      'The frames are restored from the source map of release 7ed4e7a.'
    );
  });

  it('shows no note when no frame comes from a source map', async () => {
    event.set(eventWith(FRAME));

    expect(await note()).toBeUndefined();
  });
});
