export interface GitObservation {
 repository:string;
 branch:string|null;
 head:string|null;
 stagedFiles:{path:string;status:string;beforeBlob:string;indexBlob:string;beforeMode:string;indexMode:string}[];
 stagedDigest:string|null;
 warnings:string[];
}
export interface GitObservationResult {localBefore?:GitObservation;localAfter?:GitObservation}
