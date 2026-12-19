// OSV 1.6 advisory record (https://ossf.github.io/osv-schema/).
export interface OsvEvent {
  introduced?: string;
  fixed?: string;
}

export interface OsvAffected {
  package: { ecosystem: "npm"; name: string };
  ranges: { type: "SEMVER"; events: OsvEvent[] }[];
}

export interface OsvRecord {
  schema_version: "1.6.0";
  id: `STERNWAY-${string}-${number}`;
  summary: string;
  details: string;
  affected: OsvAffected[];
  references: { type: string; url: string }[];
  database_specific: { sternway: { evidence: string[]; bisectLog?: string; confirmed: boolean } };
}
