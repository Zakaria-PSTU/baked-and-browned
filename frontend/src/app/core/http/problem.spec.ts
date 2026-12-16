import { HttpErrorResponse } from '@angular/common/http';
import { TOO_MUCH_SITE_DATA, userMessage } from './problem';

const failed = (status: number, error: unknown = null) => new HttpErrorResponse({ status, error });

describe('userMessage', () => {
  it('tells the customer how to recover when the request headers are too large (431)', () => {
    const problem = {
      title: 'Request header fields too large',
      status: 431,
      code: 'REQUEST_HEADERS_TOO_LARGE',
    };
    expect(userMessage(failed(431, problem), 'Could not log in.')).toBe(TOO_MUCH_SITE_DATA);
    // Any server or proxy may answer 431, with or without a body.
    expect(userMessage(failed(431, '<html></html>'), 'Could not log in.')).toBe(TOO_MUCH_SITE_DATA);
  });

  it('keeps the fallback for a 400 it cannot explain', () => {
    expect(userMessage(failed(400, '<html></html>'), 'Could not log in.')).toBe(
      'Could not log in.',
    );
  });
});
