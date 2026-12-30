// Two shadow boxes from one sun. The sun light carries the far box (80 m); a second light, dark and
// only there for its shadow map, carries a fine box round the walker. The sun's direct-light loop takes
// the fine map's answer where the fragment is inside the fine box, fading into the far map at its edge.
import * as THREE from "three";

/** The sun is directional light 0 and the near box's light is directional light 1 (the order they join the scene). */
const OLD =
  "directLight.color *= ( directLight.visible && receiveShadow ) ? getShadow( directionalShadowMap[ i ], directionalLightShadow.shadowMapSize, directionalLightShadow.shadowIntensity, directionalLightShadow.shadowBias, directionalLightShadow.shadowRadius, vDirectionalShadowCoord[ i ] ) : 1.0;";

const NEW = `{
		#if ( NUM_DIR_LIGHT_SHADOWS > 1 )
		float sunShadow = 1.0;
		if ( directLight.visible && receiveShadow && directLight.color != vec3( 0.0 ) ) {
			float inside = 0.0;
			if ( UNROLLED_LOOP_INDEX == 0 ) {
				vec4 nc = vDirectionalShadowCoord[ 1 ];
				vec2 uv = nc.xy / nc.w;
				float edge = min( min( uv.x, 1.0 - uv.x ), min( uv.y, 1.0 - uv.y ) );
				inside = clamp( edge * 20.0, 0.0, 1.0 );
			}
			// The near box's own light is black and only there for its map: it takes no lookups at all.
			// Well inside the fine box the far map is not read at all: that is the cost of a frame saved.
			if ( inside < 1.0 ) {
				sunShadow = getShadow( directionalShadowMap[ i ], directionalLightShadow.shadowMapSize, directionalLightShadow.shadowIntensity, directionalLightShadow.shadowBias, directionalLightShadow.shadowRadius, vDirectionalShadowCoord[ i ] );
			}
			if ( inside > 0.0 ) {
				float nearShadow = getShadow( directionalShadowMap[ 1 ], directionalLightShadows[ 1 ].shadowMapSize, directionalLightShadows[ 1 ].shadowIntensity, directionalLightShadows[ 1 ].shadowBias, directionalLightShadows[ 1 ].shadowRadius, vDirectionalShadowCoord[ 1 ] );
				sunShadow = mix( sunShadow, nearShadow, inside );
			}
		}
		directLight.color *= sunShadow;
		#else
		${OLD}
		#endif
		}`;

/** Patches three's shared shader chunk once; true when the chunk was found. Harmless with fewer than two shadow lights. */
export function installNearShadow(): boolean {
  const chunk = THREE.ShaderChunk.lights_fragment_begin;
  if (chunk.includes("float nearShadow")) return true;
  if (!chunk.includes(OLD)) return false;
  THREE.ShaderChunk.lights_fragment_begin = chunk.replace(OLD, () => NEW);
  return true;
}
