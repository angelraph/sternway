// BackportBench scoring against the human backport.
export interface BenchScore {
  cases: number;
  exposureCorrect: number;
  backportsAccepted: number;
  refusalsCorrect: number;
}
