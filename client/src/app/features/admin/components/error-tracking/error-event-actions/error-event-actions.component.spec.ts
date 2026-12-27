import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { beforeEach, describe, expect, it } from 'vitest';
import type { ErrorEventResponse } from '@app/shared/types';
import { TranslocoTestingModuleWithLangs } from '../../../../../../test-utils/transloco-testing';
import { ErrorIssueStore } from '../../../store/error-issue.store';
import { ErrorEventActionsComponent } from './error-event-actions.component';

const EVENT: ErrorEventResponse = {
  id: 'event-1',
  issueId: 'issue-1',
  createdAt: '2026-12-15T10:27:41.000Z',
  release: '7ed4e7a',
  requestId: null,
  userId: null,
  payload: {
    breadcrumbs: [
      { kind: 'click', at: '2026-12-15T10:27:40.000Z', message: 'button' }
    ]
  }
};

describe('ErrorEventActionsComponent', () => {
  const event = signal<ErrorEventResponse | null>(null);

  beforeEach(() => {
    event.set(EVENT);
    TestBed.configureTestingModule({
      imports: [ErrorEventActionsComponent, TranslocoTestingModuleWithLangs],
      providers: [
        provideRouter([]),
        {
          provide: ErrorIssueStore,
          useValue: {
            event,
            eventLoading: signal(false),
            eventFailed: signal(false)
          }
        }
      ]
    });
  });

  async function note(): Promise<string | undefined> {
    const fixture = TestBed.createComponent(ErrorEventActionsComponent);

    await fixture.whenStable();

    const element: HTMLElement = fixture.nativeElement;

    return element.querySelector('.actions-note')?.textContent?.trim();
  }

  it('states which actions are kept', async () => {
    expect(await note()).toBe(
      'The last 30 actions before the error. Button texts and field values are not recorded.'
    );
  });

  it('shows no caption for an event with no actions', async () => {
    event.set({ ...EVENT, payload: {} });

    expect(await note()).toBeUndefined();
  });
});
