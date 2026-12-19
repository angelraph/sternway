// Night scheduler loop (cookbook 41): one pass every schedule.passEveryMin minutes.
export interface NightOptions {
  night: string;
  passEveryMin: number;
  nightHours: number;
}

export interface PassSummary {
  pass: number;
  advanced: number;
  heartbeat: boolean;
}
