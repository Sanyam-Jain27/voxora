export interface RateRule {
  limit: number;
  windowSec: number;
}

export const rateLimits = {
  register: { limit: 10, windowSec: 60 } as RateRule,
  publicDefault: { limit: 60, windowSec: 60 } as RateRule,
  loginIp: { limit: 20, windowSec: 60 } as RateRule,
  loginAccount: { limit: 10, windowSec: 60 } as RateRule,
  authedUser: { limit: 60, windowSec: 60 } as RateRule,
  authedIp: { limit: 120, windowSec: 60 } as RateRule,

  // Socket.IO events
  socketSignalUser: { limit: 120, windowSec: 60 } as RateRule,
  socketSignalIp: { limit: 240, windowSec: 60 } as RateRule,
  socketTranscriptUser: { limit: 300, windowSec: 60 } as RateRule,
  socketTranscriptIp: { limit: 600, windowSec: 60 } as RateRule,
};
