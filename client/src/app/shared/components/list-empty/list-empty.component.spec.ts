import { TestBed } from '@angular/core/testing';
import { TranslocoTestingModuleWithLangs } from '../../../../test-utils/transloco-testing';
import { ListEmptyComponent } from './list-empty.component';

describe('ListEmptyComponent', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [ListEmptyComponent, TranslocoTestingModuleWithLangs]
    });
  });

  async function render(
    inputs: { filtered?: boolean; failed?: boolean } = {},
    onRetry = vi.fn()
  ): Promise<HTMLElement> {
    const fixture = TestBed.createComponent(ListEmptyComponent);

    fixture.componentRef.setInput('icon', 'shield');
    fixture.componentRef.setInput('message', 'No roles yet');
    fixture.componentRef.setInput('failed', inputs.failed ?? false);
    fixture.componentRef.setInput('filtered', inputs.filtered ?? false);
    fixture.componentInstance.retry.subscribe(onRetry);

    fixture.detectChanges();
    await fixture.whenStable();

    return fixture.nativeElement as HTMLElement;
  }

  it('shows the icon and the message when no filter is active', async () => {
    const host = await render();

    const icon = host.querySelector('mat-icon');

    expect(icon?.textContent?.trim()).toBe('shield');
    expect(icon?.getAttribute('aria-hidden')).toBe('true');
    expect(host.querySelector('.empty-message')?.textContent?.trim()).toBe(
      'No roles yet'
    );
  });

  it('says that no row matches when a filter is active', async () => {
    const host = await render({ filtered: true });

    expect(host.querySelector('.empty-message')?.textContent?.trim()).toBe(
      'Nothing matches these filters'
    );
    expect(host.querySelector('button')).toBeNull();
  });

  it('says that the load failed and offers a retry, filters or not', async () => {
    const onRetry = vi.fn();
    const host = await render({ failed: true, filtered: true }, onRetry);

    expect(host.querySelector('.empty-message')?.textContent?.trim()).toBe(
      'Could not load the data'
    );

    host.querySelector('button')?.click();

    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
