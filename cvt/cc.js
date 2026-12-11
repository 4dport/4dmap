import Protobuf from 'https://unpkg.com/pbf@4.0.1/index.js';
import {VectorTile} from 'https://esm.run/@mapbox/vector-tile@2.0.3/index.js';
import tileToProtobuf from 'https://esm.run/vt-pbf@3.1.3/index.js';
import { 基礎字對 } from './Characters.js';
import { 基礎字對倭 } from './CharactersJP.js';
import { 逕轉一對多字對,微調字對 } from './Finetunes.js'
import { 詞表 } from './詞表.js';
import { 坐標條件表 } from './據坐標轉字表.js';
const 濾類 = [
	[/发/g,["beauty","hairdresser_supply","hairdresser"],"髮","發"],
	[/面/g,["restaurant","food_court","bakery","fast_food"],"麵","面"],
	[/(?<![府平甘同景太上红紅鹿雲漆渋澁澀涩磯宗富涌守塩鹽熊深越瀬瀨岡小刈読讀北ケ曼]|世田|小千)谷(?![山城])/g,["restaurant","food_court","bakery","fast_food"],"穀","谷"],
	[/咸(?![阳宁安丰镜兴州郡平新顺亨])/g,["restaurant","food_court","bakery","fast_food","beverages","cafe"],"鹹","咸"]
];
function 括號轉全形(str){
	return str.replace(/\s*\(\s*/g,'（').replace(/\s*\)\s*/g,'）');
}
function 一對一轉字(str){
	var 轉得 = str.split('');// 未慮擴展平面
	for (const 字對 of [基礎字對,基礎字對倭,微調字對,逕轉一對多字對]){
		let 字映射 = new Map(字對);
		轉得 = 轉得.map(c => 字映射.get(c) || c);
	}
	轉得 = 括號轉全形(轉得.join(''));
	return 轉得;
}
function 微調(str){
	const 字映射 = new Map(微調字對);
	return 括號轉全形(str.split('').map(c => 字映射.get(c) || c).join(''));
}
const 經緯盈朒 = {"䣊":0.1, "村":0.15, "町":0.15, "鄼":0.3, "鄉":0.4, "鎮":0.4, "區":0.8, "縣":1.2, "市":1.2, "州":2.5, "郡":2.4};
function 轉坐標(z, x, y){
	const R = 6378137.0;
	const WORLD_HALF = Math.PI * R;
	const tileCount = 1 << z;
	const tileSizeM = (2 * WORLD_HALF) / tileCount;
	const westM = -WORLD_HALF + x * tileSizeM;
	const eastM = westM + tileSizeM;
	const northM = WORLD_HALF - y * tileSizeM;
	const southM = northM - tileSizeM;
	function mercatorToLonLat(mx, my) {
		const lon = mx / R;
		const lat = 2 * Math.atan(Math.exp(my / R)) - Math.PI / 2;
		return [lon * 180 / Math.PI, lat * 180 / Math.PI];
	}
	// const [westLon, northLat] = mercatorToLonLat(westM, northM);
	// const [eastLon, southLat] = mercatorToLonLat(eastM, southM);
	const [centerLon, centerLat] = mercatorToLonLat((westM + eastM) / 2, (northM + southM) / 2);
	// return { centerLon, centerLat, westLon, eastLon, northLat, southLat };
	return [centerLon, centerLat];
}
function 坐標在內(點, 範圍){
	if (範圍.includes(')')){
		// 多邊形
		return true;
	} else if (範圍.includes(',')){
		let 範圍值列 = 範圍.split(',').map(x=>x.trim());
		範圍值列[0] = Number(範圍值列[0]); 範圍值列[1] = Number(範圍值列[1]);
		範圍值列[2] = isNaN(範圍值列[2]) ? (經緯盈朒[範圍值列[2]] || 0.5) : Number(範圍值列[2]);
		if (點[0] >= 範圍值列[0] - 範圍值列[2] && 點[0] <= 範圍值列[0] + 範圍值列[2] && 點[1] >= 範圍值列[1] - 範圍值列[2] && 點[1] <= 範圍值列[1] + 範圍值列[2])
			return true;
		else return false;
	} else {
		const 範圍值 = 範圍.split(/\s+/).map(x=>Number(x));
		if (點[0] >= 範圍值[0] && 點[0] <= 範圍值[1] && 點[1] >= 範圍值[2] && 點[1] <= 範圍值[3])
			return true;
		else return false;
	}
}
function 轉地名(徵, _zxy){
	const 屬性彙 = 徵.properties;
	// 據坐標轉詞
	if (_zxy[1] > 8){
		const 坐標 = 轉坐標(_zxy[1], _zxy[2], _zxy[3]);
		for (const 條 of 坐標條件表){
			if ((['內','内'].indexOf(條[3])>=0 && 坐標在內(坐標, 條[2])) || (條[3]=='外' && !坐標在內(坐標, 條[2]))){
				for (const 名文 of ["name:zh","name"]){
					if (typeof 屬性彙[名文] ==='string'){
						屬性彙[名文] = 屬性彙[名文].replace(條[0], 條[1]);
						break;
					}
				}
			}
		}
	}
	// 據詞表轉詞
	if (typeof 屬性彙["name:zh-Hant"] !=='string')
		for (const 名文 of ["name:zh","name"]){
			if (typeof 屬性彙[名文] ==='string'){
				for (const [簡化字, 正字] of 詞表){
					屬性彙[名文] = 屬性彙[名文].replace(簡化字, 正字);
				}
				break;
			}
		}
	// 據性質轉字
	if (typeof 屬性彙["name:zh-Hant"] !=='string' && typeof 屬性彙["class"] !=='undefined')
		for (const [簡化字, 屬類集, 是則, 否則] of 濾類){
			for (const 名文 of ["name:zh","name"]){//jp
				if (typeof 屬性彙[名文] ==='string'){
					if (簡化字.test(屬性彙[名文]))
						if (屬類集.includes(屬性彙["class"])){
							屬性彙[名文] = 屬性彙[名文].replace(簡化字, 是則);
						} else {
							屬性彙[名文] = 屬性彙[名文].replace(簡化字, 否則);
						}
					break;
				}
			}
		}
	// 末了一對一機械轉字
	if (typeof 屬性彙["name:zh-Hant"] ==='string')
		屬性彙["name:zh-Hant"] = 微調(屬性彙["name:zh-Hant"]);
	else if (typeof 屬性彙["name:zh"] ==='string')
		屬性彙["name:zh"] = 一對一轉字(屬性彙["name:zh"]);
	else if (typeof 屬性彙["name"] ==='string')
		屬性彙["name"] = 一對一轉字(屬性彙["name"]);
}
export async function 轉瓦內字(url){
	return fetch(url).then((response) => response.arrayBuffer()).then((data) => new VectorTile(new Protobuf(data))).then((tile) => ({
		layers: Object.entries(tile.layers).reduce((acc, [layerId, layer]) => ({...acc,
			[layerId]: {...layer,
				feature: (index) => {
					const feature = layer.feature(index);
					if (feature.properties) {
						const _zxy = url.match(/\/(\d+)\/(\d+)\/(\d+)\.pbf$/).map(Number);
						轉地名(feature, _zxy);//, feature.geometry
					}
					return feature;
				}
			}
		}), {})
	})).then((tile) => tileToProtobuf(tile).buffer).then((data) => ({ data }));
}