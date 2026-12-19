// BackportBench: replays historical fixes whose human backports are known.
export interface BenchCase {
  pr: number;
  line: string;
  humanBackportSha: string;
}
