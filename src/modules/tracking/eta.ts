import type { Coordinates } from '../../shared/validation.ts';

export function distanceKm(a:Coordinates,b:Coordinates) {
  const radians=(x:number)=>x*Math.PI/180;
  const dLat=radians(b.lat-a.lat), dLng=radians(b.lng-a.lng);
  const h=Math.sin(dLat/2)**2+Math.cos(radians(a.lat))*Math.cos(radians(b.lat))*Math.sin(dLng/2)**2;
  return 6371*2*Math.asin(Math.sqrt(Math.min(1,h)));
}

export function etaSeconds(location:Coordinates, pickup:Coordinates, delivery:Coordinates, pickedUp:boolean) {
  const distance=pickedUp?distanceKm(location,delivery):distanceKm(location,pickup)+distanceKm(pickup,delivery);
  // Straight-line estimate with a road-distance factor and 20 km/h urban speed.
  return Math.ceil(distance*1.3/20*3600)+(pickedUp?0:120);
}
