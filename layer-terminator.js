export class TerminatorLayer {
	constructor({
		id = "terminator",
		updateInterval = 60000,
		nightOpacity = 0.50,
		astronomicalOpacity = 0.50,
		nauticalOpacity = 0.45,
		civilOpacity = 0.35,
		granularity = 128,
		createTileMesh
	} = {}) {
		this.id = id;
		this.type = "custom";
		this.renderingMode = "2d";

		this.updateInterval = updateInterval;
		this.opacities = [
			nightOpacity,
			astronomicalOpacity,
			nauticalOpacity,
			civilOpacity
		];

		this.granularity = granularity;
		this.createTileMesh = createTileMesh;

		this.map = null;
		this.gl = null;
		this.timer = null;

		this.programs = new Map();

		this.vertexBuffer = null;
		this.indexBuffer = null;
		this.indexCount = 0;

		this.sun = getSubsolarPoint(new Date());
	}

	onAdd(map, gl) {
		this.map = map;
		this.gl = gl;

		if (typeof this.createTileMesh !== "function") {
			throw new Error(
				"TerminatorLayer requires maplibregl.createTileMesh"
			);
		}

		// Generate a subdivided global mesh with both polar extensions.
		const mesh = this.createTileMesh(
			{
				granularity: this.granularity,
				generateBorders: false,
				extendToNorthPole: true,
				extendToSouthPole: true
			},
			"16bit"
		);

		this.vertexBuffer = gl.createBuffer();
		gl.bindBuffer(gl.ARRAY_BUFFER, this.vertexBuffer);
		gl.bufferData(gl.ARRAY_BUFFER, mesh.vertices, gl.STATIC_DRAW);

		this.indexBuffer = gl.createBuffer();
		gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.indexBuffer);
		gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.indices, gl.STATIC_DRAW);

		this.indexCount = mesh.indices.byteLength / (mesh.uses32bitIndices ? 4 : 2);
		this.indexType = mesh.uses32bitIndices ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT;

		gl.bindBuffer(gl.ARRAY_BUFFER, null);
		gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);

		this.updateSun();

		this.timer = setInterval(() => {
			this.updateSun();
			this.map?.triggerRepaint();
		}, this.updateInterval);
	}

	updateSun(date = new Date()) {
		this.sun = getSubsolarPoint(date);
	}

	getProgram(gl, shaderData) {
		const key = shaderData.variantName;

		if (this.programs.has(key)) {
			return this.programs.get(key);
		}

		const vertexSource = `#version 300 es
${shaderData.vertexShaderPrelude}
${shaderData.define}

in vec2 a_pos;
out highp vec2 v_mercator;

void main() {
	// Mesh coordinates are in tile coordinates [0, 8192].
	// MapLibre's default custom-layer projection uniforms expect
	// normalized world coordinates [0, 1].
	v_mercator = a_pos / 8192.0;

	gl_Position = projectTile(v_mercator);
}
`;

		const fragmentSource = `#version 300 es
precision highp float;

in highp vec2 v_mercator;
out vec4 fragColor;

uniform vec2 u_sunLonLat;
uniform vec4 u_opacities;

const float PI = 3.141592653589793;

float degToRad(float d) {
	return d * PI / 180.0;
}

float radToDeg(float r) {
	return r * 180.0 / PI;
}

float harmonicSlope(float a, float b) {
	if (a <= 0.0 || b <= 0.0) {
		return 0.0;
	}
	return 2.0 * a * b / (a + b);
}

float hermite(
	float y0,
	float y1,
	float m0,
	float m1,
	float t
) {
	float t2 = t * t;
	float t3 = t2 * t;

	return
		(2.0 * t3 - 3.0 * t2 + 1.0) * y0 +
		(t3 - 2.0 * t2 + t) * 6.0 * m0 +
		(-2.0 * t3 + 3.0 * t2) * y1 +
		(t3 - t2) * 6.0 * m1;
}

float twilightAlpha(float altitude) {
	float x = clamp(-altitude, 0.0, 18.0);

	float y0 = 0.0;
	float y1 = u_opacities.w;
	float y2 = u_opacities.z;
	float y3 = u_opacities.y;

	float d0 = (y1 - y0) / 6.0;
	float d1 = (y2 - y1) / 6.0;
	float d2 = (y3 - y2) / 6.0;

	float m0 = d0;
	float m1 = harmonicSlope(d0, d1);
	float m2 = harmonicSlope(d1, d2);
	float m3 = d2;

	if (altitude >= 0.0) return 0.0;
	if (x >= 18.0) return y3;

	float segment = floor(x / 6.0);
	float t = (x - segment * 6.0) / 6.0;

	if (segment < 1.0)
		return hermite(y0, y1, m0, m1, t);

	if (segment < 2.0)
		return hermite(y1, y2, m1, m2, t);

	return hermite(y2, y3, m2, m3, t);
}

void main() {
	// Normalized world Mercator coordinates.
	float lon = v_mercator.x * 360.0 - 180.0;
	float mercY = v_mercator.y;

	// Inverse Mercator.
	float lat = radToDeg(
		atan(sinh(PI * (1.0 - 2.0 * mercY)))
	);

	float sunLon = degToRad(u_sunLonLat.x);
	float sunLat = degToRad(u_sunLonLat.y);

	float longitude = degToRad(lon);
	float latitude = degToRad(lat);

	vec3 surface = vec3(
		cos(latitude) * cos(longitude),
		cos(latitude) * sin(longitude),
		sin(latitude)
	);

	vec3 sunDirection = vec3(
		cos(sunLat) * cos(sunLon),
		cos(sunLat) * sin(sunLon),
		sin(sunLat)
	);

	float sinAltitude = clamp(
		dot(surface, sunDirection),
		-1.0,
		1.0
	);

	float altitude = radToDeg(asin(sinAltitude));
	float alpha = twilightAlpha(altitude);

	if (alpha <= 0.001) {
		discard;
	}

	fragColor = vec4(0.0, 0.0, 0.0, alpha);
}
`;

		const program = this.compileProgram(
			gl,
			vertexSource,
			fragmentSource
		);

		const uniforms = [
			"u_projection_fallback_matrix",
			"u_projection_matrix",
			"u_projection_tile_mercator_coords",
			"u_projection_clipping_plane",
			"u_projection_transition",
			"u_sunLonLat",
			"u_opacities"
		];

		const locations = {
			aPos: gl.getAttribLocation(program, "a_pos")
		};

		for (const name of uniforms) {
			locations[name] = gl.getUniformLocation(program, name);
		}

		const result = { program, locations };
		this.programs.set(key, result);

		return result;
	}

	compileProgram(gl, vertexSource, fragmentSource) {
		const compile = (type, source) => {
			const shader = gl.createShader(type);

			gl.shaderSource(shader, source);
			gl.compileShader(shader);

			if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
				const message = gl.getShaderInfoLog(shader);
				gl.deleteShader(shader);

				throw new Error(
					`Terminator shader error:\n${message}`
				);
			}

			return shader;
		};

		const vs = compile(gl.VERTEX_SHADER, vertexSource);
		const fs = compile(gl.FRAGMENT_SHADER, fragmentSource);

		const program = gl.createProgram();

		gl.attachShader(program, vs);
		gl.attachShader(program, fs);
		gl.linkProgram(program);

		gl.deleteShader(vs);
		gl.deleteShader(fs);

		if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
			const message = gl.getProgramInfoLog(program);
			gl.deleteProgram(program);

			throw new Error(
				`Terminator link error:\n${message}`
			);
		}

		return program;
	}

	render(gl, args) {
		if (!this.vertexBuffer || !this.indexBuffer) {
			return;
		}

		const { program, locations: u } =
			this.getProgram(gl, args.shaderData);

		const p = args.defaultProjectionData;

		gl.useProgram(program);

		// MapLibre projection uniforms.
		gl.uniformMatrix4fv(
			u.u_projection_fallback_matrix,
			false,
			p.fallbackMatrix
		);

		gl.uniformMatrix4fv(
			u.u_projection_matrix,
			false,
			p.mainMatrix
		);

		gl.uniform4fv(
			u.u_projection_tile_mercator_coords,
			p.tileMercatorCoords
		);

		gl.uniform4fv(
			u.u_projection_clipping_plane,
			p.clippingPlane
		);

		gl.uniform1f(
			u.u_projection_transition,
			p.projectionTransition
		);

		// Sun position and opacity settings.
		gl.uniform2f(
			u.u_sunLonLat,
			this.sun.longitude,
			this.sun.latitude
		);

		gl.uniform4fv(
			u.u_opacities,
			this.opacities
		);

		// Bind vertex buffer.
		gl.bindBuffer(
			gl.ARRAY_BUFFER,
			this.vertexBuffer
		);

		gl.enableVertexAttribArray(u.aPos);

		gl.vertexAttribPointer(
			u.aPos,
			2,
			gl.SHORT,
			false,
			0,
			0
		);

		// Bind index buffer.
		gl.bindBuffer(
			gl.ELEMENT_ARRAY_BUFFER,
			this.indexBuffer
		);

		// Rendering state.
		gl.disable(gl.DEPTH_TEST);
		gl.disable(gl.CULL_FACE);

		gl.enable(gl.BLEND);
		gl.blendFunc(
			gl.SRC_ALPHA,
			gl.ONE_MINUS_SRC_ALPHA
		);

		gl.drawElements(
			gl.TRIANGLES,
			this.indexCount,
			this.indexType,
			0
		);

		// Cleanup.
		gl.disableVertexAttribArray(u.aPos);

		gl.bindBuffer(gl.ARRAY_BUFFER, null);
		gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
		gl.useProgram(null);
	}

	onRemove(map, gl) {
		if (this.timer !== null) {
			clearInterval(this.timer);
			this.timer = null;
		}

		if (this.vertexBuffer) {
			gl.deleteBuffer(this.vertexBuffer);
			this.vertexBuffer = null;
		}

		if (this.indexBuffer) {
			gl.deleteBuffer(this.indexBuffer);
			this.indexBuffer = null;
		}

		for (const { program } of this.programs.values()) {
			gl.deleteProgram(program);
		}

		this.programs.clear();

		this.map = null;
		this.gl = null;
	}
}


/**
 * Approximate subsolar point from a JavaScript Date.
 * UTC is used internally through the Unix timestamp.
 */
export function getSubsolarPoint(date = new Date()) {
	const rad = Math.PI / 180;
	const deg = 180 / Math.PI;

	const normalize360 = x =>
		((x % 360) + 360) % 360;

	const jd = date.getTime() / 86400000 + 2440587.5;
	const T = (jd - 2451545.0) / 36525.0;

	const L0 = normalize360(
		280.46646 +
		T * (36000.76983 + 0.0003032 * T)
	);

	const M = (
		357.52911 +
		T * (35999.05029 - 0.0001537 * T)
	) * rad;

	const C =
		Math.sin(M) * (
			1.914602 -
			T * (0.004817 + 0.000014 * T)
		) +
		Math.sin(2 * M) * (
			0.019993 - 0.000101 * T
		) +
		Math.sin(3 * M) * 0.000289;

	const trueLongitude = L0 + C;

	const omega = (125.04 - 1934.136 * T) * rad;

	const apparentLongitude =
		trueLongitude -
		0.00569 -
		0.00478 * Math.sin(omega);

	const seconds =
		21.448 -
		T * (46.815 + T * (0.00059 - 0.001813 * T));

	const meanObliquity =
		23 + (26 + seconds / 60) / 60;

	const obliquity =
		(meanObliquity + 0.00256 * Math.cos(omega)) * rad;

	const lambda = apparentLongitude * rad;

	const rightAscension = Math.atan2(
		Math.cos(obliquity) * Math.sin(lambda),
		Math.cos(lambda)
	);

	const declination = Math.asin(
		Math.sin(obliquity) * Math.sin(lambda)
	);

	const gmst = normalize360(
		280.46061837 +
		360.98564736629 * (jd - 2451545.0) +
		0.000387933 * T * T -
		T * T * T / 38710000.0
	);

	const longitude =
		(
			(
				(rightAscension * deg - gmst + 180) % 360 +
				360
			) % 360
		) - 180;

	return {
		longitude,
		latitude: declination * deg
	};
}