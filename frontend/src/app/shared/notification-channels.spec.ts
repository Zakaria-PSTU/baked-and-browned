import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { NotificationChannels } from './notification-channels';

const URL = '/api/v1/notifications/channels';

describe('NotificationChannels', () => {
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('is unknown until the server answers, and then says whether SMS is sent', () => {
    const channels = TestBed.inject(NotificationChannels);
    expect(channels.sms()).toBeNull();

    http.expectOne(URL).flush({ sms: false });
    expect(channels.sms()).toBe(false);
  });

  it('reports SMS on when the server says so, with one read only', () => {
    const channels = TestBed.inject(NotificationChannels);
    http.expectOne(URL).flush({ sms: true });
    expect(channels.sms()).toBe(true);
    // Fixed per deployment: reading the signal again asks nothing more.
    expect(channels.sms()).toBe(true);
    http.expectNone(URL);
  });

  it('stays unknown, never "SMS on", when the read fails', () => {
    const channels = TestBed.inject(NotificationChannels);
    http.expectOne(URL).flush(null, { status: 500, statusText: 'Server Error' });
    expect(channels.sms()).toBeNull();
  });
});
