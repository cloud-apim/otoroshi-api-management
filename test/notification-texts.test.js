// What a notification says, in the language of its reader, without a database: a kind written from its values
// in English and in French; a notification of before, without its values, read as it was written.

import { describe, expect, test } from 'bun:test';
import { KINDS, inLanguage, langOf, writeNotification } from '../server/domain/notification-texts.js';
import { EMAIL_KINDS } from '../server/domain/email.js';

describe('the texts of the notifications', () => {
  test('a subscription accepted, in English and in French', () => {
    const v = { application: 'Shop', plan: 'Gold', api: 'Books 1.0.0', status: 'active', message: 'Welcome' };
    expect(writeNotification('subscription.accept', v, 'en')).toEqual({ title: 'Shop — Gold: accepted', body: 'Welcome' });
    expect(writeNotification('subscription.accept', v, 'fr')).toEqual({ title: 'Shop — Gold : acceptée', body: 'Welcome' });
    expect(writeNotification('subscription.accept', { ...v, status: 'pending_payment' }, 'fr').title).toBe('Shop — Gold : acceptée, à payer');
  });

  test('dates in the words of the reader', () => {
    const v = { application: 'Shop', plan: 'Trial', date: '2027-01-22T10:00:00Z', days: 7, renewable: false };
    expect(writeNotification('subscription.expiring', v, 'en').title).toBe('Shop — Trial: ends on 22 January 2027');
    expect(writeNotification('subscription.expiring', v, 'fr').title).toBe('Shop — Trial : se termine le 22 janvier 2027');
    expect(writeNotification('subscription.expiring', v, 'fr').body).toBe('Dans 7 jours, ses clés cessent de fonctionner.');
  });

  test('every kind sent by email has its text in both languages', () => {
    for (const kind of [...EMAIL_KINDS.portal, ...EMAIL_KINDS.console]) {
      expect(KINDS).toContain(kind);
      expect(writeNotification(kind, {}, 'fr')).not.toBeNull();
    }
  });

  test('a language it does not speak reads English; one of before, as it was written', () => {
    expect(langOf('de')).toBe('en');
    expect(langOf('fr-CA')).toBe('fr');
    const old = { kind: 'subscription.accept', title: 'as written', body: '', values: null };
    expect(inLanguage(old, 'fr')).toBe(old);
    expect(inLanguage({ kind: 'unknown.kind', title: 'x', values: { a: 1 } }, 'fr').title).toBe('x');
  });
});
