import { senderDomain } from './mail.service';

describe('senderDomain', () => {
  it('reads the domain of a bare address and of a named address', () => {
    expect(senderDomain('noreply@notify.example.test')).toBe(
      'notify.example.test'
    );
    expect(senderDomain('Nexus <noreply@notify.example.test>')).toBe(
      'notify.example.test'
    );
  });

  it('refuses an address with no domain', () => {
    expect(() => senderDomain('noreply')).toThrow(
      'SMTP_FROM has no domain: noreply'
    );
  });
});
