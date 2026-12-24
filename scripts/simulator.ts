import 'dotenv/config';
import { createHmac,randomUUID } from 'node:crypto';

const BASE=(process.env.API_URL??'http://localhost:3000').replace(/\/$/,'');
const secret=process.env.PAYMENT_WEBHOOK_SECRET;
if(!secret)throw new Error('Set PAYMENT_WEBHOOK_SECRET');
const riderCount=Number(process.env.SIM_RIDERS??100);
const orderCount=Number(process.env.SIM_ORDERS??200);
const deadlineMs=Number(process.env.SIM_DEADLINE_MS??120000);
if(![riderCount,orderCount,deadlineMs].every(n=>Number.isSafeInteger(n)&&n>0))throw new Error('Invalid simulator configuration');

type Actor={id:string;token:string;capacity?:number};
type Order={id:string;status:string;rider_id:string|null;total:number};
type Offer={offer_id:string;order_id:string};
const wait=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
async function api<T>(path:string,{method='GET',token,body,headers={}}:{method?:string;token?:string;body?:unknown;headers?:Record<string,string>}={}):Promise<T>{
  const response=await fetch(BASE+path,{method,headers:{...(token?{Authorization:'Bearer '+token}:{}),...(body!==undefined?{'Content-Type':'application/json'}:{}),...headers},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(15000)});
  if(!response.ok)throw new Error(response.status+' '+path+': '+await response.text());
  return await response.json() as T;
}
async function mapLimit<T>(items:T[],limit:number,fn:(item:T,index:number)=>Promise<void>){
  let i=0;
  await Promise.all(Array.from({length:Math.min(limit,items.length)},async()=>{
    for(;;){const index=i++;if(index>=items.length)return;await fn(items[index],index)}
  }));
}
const near={lat:28.61,lng:77.21};
const actors=await api<{riders:Actor[];restaurants:Actor[];customers:Actor[]}>('/api/eval/actors',{method:'POST',body:{riders:riderCount,restaurants:10,customers:Math.min(100,orderCount),near,rider_capacity:2}});
const positions=actors.riders.map((r,i)=>({id:r.id,lat:near.lat+(i%10)*0.0005,lng:near.lng+Math.floor(i/10)*0.0005}));
let pingBusy=false;
async function ping(){
  if(pingBusy)return;
  pingBusy=true;
  try{
    await mapLimit(actors.riders,20,async(r,i)=>{
      const pos=positions[i];
      pos.lat+=(Math.random()-0.5)*0.0003;pos.lng+=(Math.random()-0.5)*0.0003;
      await api('/api/riders/'+r.id+'/location',{method:'POST',token:r.token,body:{lat:pos.lat,lng:pos.lng}});
    });
  }finally{pingBusy=false}
}
await ping();
const pings=setInterval(()=>void ping().catch(err=>console.error('Ping failed',err.message)),5000);
const orderIds=new Set<string>(), assigned=new Map<string,string>(), delivered=new Set<string>();
const active=new Map<string,number>();
const started=Date.now();let peak=0,failed:unknown;
const setStatus=(id:string,actor:Actor,status:string)=>api<Order>('/api/orders/'+id+'/status',{method:'POST',token:actor.token,body:{status}});
const produce=mapLimit(Array.from({length:orderCount},(_,i)=>i),20,async i=>{
  const restaurant=actors.restaurants[i%actors.restaurants.length],customer=actors.customers[i%actors.customers.length];
  const order=await api<Order>('/api/orders',{method:'POST',token:customer.token,headers:{'Idempotency-Key':randomUUID()},body:{restaurant_id:restaurant.id,total:100,delivery_location:{lat:near.lat+0.005,lng:near.lng+(i%10)*0.0005}}});
  if(orderIds.has(order.id))throw new Error('Unexpected duplicate order ID');
  orderIds.add(order.id);
  const event={id:randomUUID(),type:'payment.succeeded',data:{order_id:order.id,amount:order.total}};
  const t=Math.floor(Date.now()/1000),sig=createHmac('sha256',secret!).update(t+'.'+JSON.stringify(event)).digest('hex');
  await api('/api/payments/webhook',{method:'POST',body:event,headers:{'X-Signature':'t='+t+',v1='+sig}});
  await setStatus(order.id,restaurant,'ACCEPTED');
  await setStatus(order.id,restaurant,'READY');
}).catch(err=>{failed=err});
const inFlight=new Set<string>();
try{
  while(delivered.size<orderCount&&Date.now()-started<deadlineMs&&!failed){
    await mapLimit(actors.riders,20,async rider=>{
      const {offers}=await api<{offers:Offer[]}>('/api/riders/'+rider.id+'/offers',{token:rider.token});
      await Promise.all(offers.map(async offer=>{
        if(inFlight.has(offer.offer_id))return;
        inFlight.add(offer.offer_id);
        const previous=assigned.get(offer.order_id);
        if(previous&&previous!==rider.id)throw new Error('Double assignment: '+offer.order_id);
        if(previous)return;
        const order=await api<Order>('/api/riders/'+rider.id+'/offers/'+offer.offer_id+'/accept',{method:'POST',token:rider.token});
        if(order.rider_id!==rider.id)throw new Error('Wrong rider assignment');
        assigned.set(order.id,rider.id);
        const load=(active.get(rider.id)??0)+1;active.set(rider.id,load);peak=Math.max(peak,load);
        if(load>rider.capacity!)throw new Error('Capacity exceeded: '+rider.id);
        await setStatus(order.id,rider,'PICKED_UP');
        // A short simulated trip allows multiple accepted orders to overlap.
        await wait(100);
        await setStatus(order.id,rider,'DELIVERED');
        delivered.add(order.id);active.set(rider.id,(active.get(rider.id)??1)-1);
      }));
    });
    await wait(150);
  }
  await produce;
  if(failed)throw failed;
  const elapsed=(Date.now()-started)/1000;
  console.log(JSON.stringify({riders:riderCount,orders:orderIds.size,assigned:assigned.size,delivered:delivered.size,peakObservedRiderLoad:peak,elapsedSeconds:elapsed},null,2));
  if(delivered.size!==orderCount)throw new Error('Simulation did not finish before deadline');
}finally{clearInterval(pings)}
