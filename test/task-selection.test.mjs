import {test} from 'node:test';
import assert from 'node:assert/strict';
import {rankEntries} from '../dist/task-selection.js';

const features = [{id:'shipping',title:'Shipment tracking',description:'Track dispatched parcels.'},
                  {id:'billing',title:'Invoice processing',description:'Calculate invoice totals.'}];
function entry(id, layer, title, featureIds, refs=['shared.ts'], links=[]) {
  return {id,layer,title,text:title,refs,featureIds,links};
}
const entries = [
  entry('arrival','behavior','Track shipment arrival',['shipping']),
  entry('parcel','code','Dispatch parcels',['shipping']),
  entry('delivery','checks','Shipment tracking regression',['shipping']),
  entry('charge','code','Calculate invoice totals',['billing']),
  entry('api','architecture','Common API',['shipping','billing'],['shared.ts'],['parcel','charge']),
  entry('policy','rules','Only supported destinations',[],[],['arrival'])
];
test('narrow tasks keep supporting evidence without expanding through shared files or a hub',()=>{
 const ids=rankEntries('Track shipment arrival',[],features,entries).map(e=>e.id);
 assert.deepEqual(new Set(ids),new Set(['arrival','parcel','delivery','policy']));
});
test('explicit scope overrides unrelated text and unrelated queries return no hits',()=>{
 assert.deepEqual(rankEntries('Shipment arrival',['billing'],features,entries).map(e=>e.id),['charge']);
 assert.deepEqual(rankEntries('Photosynthesis',[],features,entries),[]);
});
