import { readRotationEvidence } from './rotation-evidence';

const SID = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

describe('readRotationEvidence', () => {
  it('reads only the named session cookie', () => {
    const jar = `XSRF-TOKEN=x; bb_rot_${OTHER}=o; bb_rot_${SID}=abc`;
    expect(readRotationEvidence(SID, jar)).toBe('abc');
  });

  it('is null when missing, empty or repeated (ambiguous)', () => {
    expect(readRotationEvidence(SID, `XSRF-TOKEN=x; bb_rot_${OTHER}=o`)).toBeNull();
    expect(readRotationEvidence(SID, `bb_rot_${SID}=`)).toBeNull();
    expect(readRotationEvidence(SID, `bb_rot_${SID}=a; bb_rot_${SID}=b`)).toBeNull();
  });

  it('is not fooled by the shared CSRF cookie', () => {
    expect(readRotationEvidence(SID, 'XSRF-TOKEN=fresh-bootstrap')).toBeNull();
  });
});
