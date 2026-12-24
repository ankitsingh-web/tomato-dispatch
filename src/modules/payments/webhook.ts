import { createHmac, timingSafeEqual } from 'node:crypto';
import { ApiError } from '../../middleware/errors.ts';

export function verifySignature(raw:Buffer,header:string|undefined,secret:string,now=Date.now()){
  const match=header?.match(/^t=(\d+),v1=([0-9a-fA-F]{64})$/);
  const timestamp=Number(match?.[1]);
  if(!match || !Number.isSafeInteger(timestamp) || Math.abs(now/1000-timestamp)>300)
    throw new ApiError(401,'INVALID_SIGNATURE','Invalid or expired payment signature');
  const expected=createHmac('sha256',secret).update(match[1]+'.').update(raw).digest();
  if(!timingSafeEqual(expected,Buffer.from(match[2],'hex')))
    throw new ApiError(401,'INVALID_SIGNATURE','Invalid or expired payment signature');
}
