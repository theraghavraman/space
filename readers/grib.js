/* GRIB edition 1 and 2 reader for the SPACE viewer (plain browser script). */
(function () {
  "use strict";
  const R = (window.SpaceReaders = window.SpaceReaders || {});

  const MAX_FILE = 400 * 1024 * 1024;
  const MAX_VALUES = 60000000;
  const OPJ_BASE = "https://cdn.jsdelivr.net/npm/@cornerstonejs/codec-openjpeg@1.3.6/dist/";

  // ------------------------------------------------------------------ bytes
  const u16 = (b, o) => (b[o] << 8) | b[o + 1];
  const u24 = (b, o) => (b[o] << 16) | (b[o + 1] << 8) | b[o + 2];
  const u32 = (b, o) => b[o] * 16777216 + ((b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]);
  const u64 = (b, o) => u32(b, o) * 4294967296 + u32(b, o + 4);
  const s8 = (b, o) => (b[o] & 0x80 ? -(b[o] & 0x7f) : b[o]);
  const s16 = (b, o) => { const v = u16(b, o); return v & 0x8000 ? -(v & 0x7fff) : v; };
  const s24 = (b, o) => { const v = u24(b, o); return v & 0x800000 ? -(v & 0x7fffff) : v; };
  const s32 = (b, o) => { const v = u32(b, o); return v >= 2147483648 ? -(v - 2147483648) : v; };
  const MISS32 = 4294967295;
  function f32(b, o) { return new DataView(b.buffer, b.byteOffset + o, 4).getFloat32(0, false); }
  function ibm32(b, o) {
    const mant = u24(b, o + 1);
    if (mant === 0) return 0;
    const sign = b[o] & 0x80 ? -1 : 1;
    return sign * mant * 2 ** (4 * ((b[o] & 0x7f) - 64) - 24);
  }
  // Same as ecCodes codes_power(): repeated multiplication/division (so results match bit for bit).
  function cpow(s, n) {
    if (s === 0) return 1;
    if (s === 1) return n;
    let d = 1;
    while (s < 0) { d /= n; s++; }
    while (s > 0) { d *= n; s--; }
    return d;
  }
  function isGRIBAt(b, i) { return b[i] === 71 && b[i + 1] === 82 && b[i + 2] === 73 && b[i + 3] === 66; }
  function is7777(b, i) { return b[i] === 55 && b[i + 1] === 55 && b[i + 2] === 55 && b[i + 3] === 55; }

  class BitReader {
    constructor(b, byteOff, end, lenient) { this.b = b; this.p = byteOff; this.bit = 0; this.end = end === undefined ? b.length : end; this.lenient = !!lenient; }
    read(n) {
      let v = 0;
      while (n > 0) {
        if (this.p >= this.end) {
          if (this.lenient) { v = v * 2 ** n; this.bit = 0; return v; }
          throw new Error("the packed data section is shorter than its header says (truncated or corrupt message)");
        }
        const avail = 8 - this.bit;
        const take = n < avail ? n : avail;
        const x = (this.b[this.p] >> (avail - take)) & ((1 << take) - 1);
        v = take === 8 ? v * 256 + x : v * (1 << take) + x;
        n -= take;
        this.bit += take;
        if (this.bit === 8) { this.bit = 0; this.p++; }
      }
      return v;
    }
    align() { if (this.bit) { this.bit = 0; this.p++; } }
  }

  function unpackInts(b, off, end, nbits, count) {
    const out = new Float64Array(count);
    if (nbits === 0) return out;
    const br = new BitReader(b, off, end);
    if (nbits === 8) { for (let i = 0; i < count; i++) out[i] = br.read(8); return out; }
    for (let i = 0; i < count; i++) out[i] = br.read(nbits);
    return out;
  }

  // ------------------------------------------------------------------ tables
  const G2PARAM = {
    "0.0.0": ["t", "Temperature", "K"], "0.0.1": ["vtmp", "Virtual temperature", "K"], "0.0.2": ["pt", "Potential temperature", "K"],
    "0.0.3": ["papt", "Pseudo-adiabatic potential temperature", "K"], "0.0.4": ["tmax", "Maximum temperature", "K"],
    "0.0.5": ["tmin", "Minimum temperature", "K"], "0.0.6": ["dpt", "Dew point temperature", "K"], "0.0.7": ["depr", "Dew point depression", "K"],
    "0.0.8": ["lapr", "Lapse rate", "K m-1"], "0.0.9": ["tmpa", "Temperature anomaly", "K"], "0.0.10": ["lhtfl", "Latent heat net flux", "W m-2"],
    "0.0.11": ["shtfl", "Sensible heat net flux", "W m-2"], "0.0.12": ["heatx", "Heat index", "K"], "0.0.13": ["wcf", "Wind chill factor", "K"],
    "0.0.15": ["vptmp", "Virtual potential temperature", "K"], "0.0.17": ["skt", "Skin temperature", "K"], "0.0.21": ["aptmp", "Apparent temperature", "K"],
    "0.1.0": ["q", "Specific humidity", "kg kg-1"], "0.1.1": ["r", "Relative humidity", "%"], "0.1.2": ["mixr", "Humidity mixing ratio", "kg kg-1"],
    "0.1.3": ["pwat", "Precipitable water", "kg m-2"], "0.1.4": ["vapp", "Vapour pressure", "Pa"], "0.1.5": ["satd", "Saturation deficit", "Pa"],
    "0.1.6": ["e", "Evaporation", "kg m-2"], "0.1.7": ["prate", "Precipitation rate", "kg m-2 s-1"], "0.1.8": ["tp", "Total precipitation", "kg m-2"],
    "0.1.9": ["ncpcp", "Large-scale precipitation (non-convective)", "kg m-2"], "0.1.10": ["acpcp", "Convective precipitation", "kg m-2"],
    "0.1.11": ["sde", "Snow depth", "m"], "0.1.12": ["srweq", "Snowfall rate water equivalent", "kg m-2 s-1"],
    "0.1.13": ["sdwe", "Water equivalent of accumulated snow depth", "kg m-2"], "0.1.14": ["snoc", "Convective snow", "kg m-2"],
    "0.1.15": ["snol", "Large-scale snow", "kg m-2"], "0.1.16": ["snom", "Snow melt", "kg m-2"], "0.1.19": ["ptype", "Precipitation type", "code"],
    "0.1.22": ["clwmr", "Cloud mixing ratio", "kg kg-1"], "0.1.39": ["cpofp", "Percent frozen precipitation", "%"],
    "0.1.52": ["tprate", "Total precipitation rate", "kg m-2 s-1"], "0.1.64": ["tcwv", "Total column integrated water vapour", "kg m-2"],
    "0.2.0": ["wdir", "Wind direction", "degree true"], "0.2.1": ["ws", "Wind speed", "m s-1"], "0.2.2": ["u", "U component of wind", "m s-1"],
    "0.2.3": ["v", "V component of wind", "m s-1"], "0.2.4": ["strf", "Stream function", "m2 s-1"], "0.2.5": ["vp", "Velocity potential", "m2 s-1"],
    "0.2.6": ["mntsf", "Montgomery stream function", "m2 s-2"], "0.2.7": ["sgcvv", "Sigma coordinate vertical velocity", "s-1"],
    "0.2.8": ["w", "Vertical velocity (pressure)", "Pa s-1"], "0.2.9": ["wz", "Vertical velocity (geometric)", "m s-1"],
    "0.2.10": ["absv", "Absolute vorticity", "s-1"], "0.2.11": ["absd", "Absolute divergence", "s-1"], "0.2.12": ["vo", "Relative vorticity", "s-1"],
    "0.2.13": ["d", "Relative divergence", "s-1"], "0.2.14": ["pv", "Potential vorticity", "K m2 kg-1 s-1"],
    "0.2.17": ["uflx", "Momentum flux, u component", "N m-2"], "0.2.18": ["vflx", "Momentum flux, v component", "N m-2"],
    "0.2.22": ["gust", "Wind speed (gust)", "m s-1"],
    "0.3.0": ["pres", "Pressure", "Pa"], "0.3.1": ["prmsl", "Pressure reduced to MSL", "Pa"], "0.3.2": ["ptend", "Pressure tendency", "Pa s-1"],
    "0.3.3": ["icaht", "ICAO standard atmosphere reference height", "m"], "0.3.4": ["z", "Geopotential", "m2 s-2"],
    "0.3.5": ["gh", "Geopotential height", "gpm"], "0.3.6": ["h", "Geometric height", "m"], "0.3.7": ["hstdv", "Standard deviation of height", "m"],
    "0.3.8": ["presa", "Pressure anomaly", "Pa"], "0.3.9": ["gpa", "Geopotential height anomaly", "gpm"], "0.3.10": ["den", "Density", "kg m-3"],
    "0.3.18": ["blh", "Planetary boundary layer height", "m"],
    "0.4.0": ["nswrs", "Net short-wave radiation flux (surface)", "W m-2"], "0.4.1": ["nswrt", "Net short-wave radiation flux (top of atmosphere)", "W m-2"],
    "0.4.7": ["dswrf", "Downward short-wave radiation flux", "W m-2"], "0.4.8": ["uswrf", "Upward short-wave radiation flux", "W m-2"],
    "0.5.0": ["nlwrs", "Net long-wave radiation flux (surface)", "W m-2"], "0.5.1": ["nlwrt", "Net long-wave radiation flux (top of atmosphere)", "W m-2"],
    "0.5.3": ["dlwrf", "Downward long-wave radiation flux", "W m-2"], "0.5.4": ["ulwrf", "Upward long-wave radiation flux", "W m-2"],
    "0.6.0": ["cice", "Cloud ice", "kg m-2"], "0.6.1": ["tcc", "Total cloud cover", "%"], "0.6.2": ["cdcon", "Convective cloud cover", "%"],
    "0.6.3": ["lcc", "Low cloud cover", "%"], "0.6.4": ["mcc", "Medium cloud cover", "%"], "0.6.5": ["hcc", "High cloud cover", "%"],
    "0.6.6": ["cwat", "Cloud water", "kg m-2"], "0.6.7": ["cdca", "Cloud amount", "%"], "0.6.11": ["cdcb", "Cloud base", "m"], "0.6.12": ["cdct", "Cloud top", "m"],
    "0.7.0": ["pli", "Parcel lifted index (to 500 hPa)", "K"], "0.7.6": ["cape", "Convective available potential energy", "J kg-1"],
    "0.7.7": ["cin", "Convective inhibition", "J kg-1"], "0.7.8": ["hlcy", "Storm relative helicity", "m2 s-2"], "0.7.10": ["lftx", "Surface lifted index", "K"],
    "0.14.0": ["tozne", "Total ozone", "DU"], "0.14.1": ["o3mr", "Ozone mixing ratio", "kg kg-1"],
    "0.19.0": ["vis", "Visibility", "m"], "0.19.1": ["al", "Albedo", "%"], "0.19.2": ["tstm", "Thunderstorm probability", "%"],
    "2.0.0": ["lsm", "Land cover (1=land, 0=sea)", "Proportion"], "2.0.1": ["sr", "Surface roughness", "m"], "2.0.2": ["tsoil", "Soil temperature", "K"],
    "2.0.3": ["soilm", "Soil moisture content", "kg m-2"], "2.0.4": ["veg", "Vegetation", "%"], "2.0.5": ["watr", "Water runoff", "kg m-2"],
    "2.0.7": ["orog", "Model terrain height", "m"], "2.3.0": ["slt", "Soil type", "code"],
    "10.0.3": ["swh", "Significant height of combined wind waves and swell", "m"], "10.0.4": ["wvdir", "Direction of wind waves", "degree true"],
    "10.0.5": ["shww", "Significant height of wind waves", "m"], "10.0.6": ["mpww", "Mean period of wind waves", "s"],
    "10.0.7": ["swdir", "Direction of swell waves", "degree true"], "10.0.8": ["shts", "Significant height of swell waves", "m"],
    "10.0.9": ["mpts", "Mean period of swell waves", "s"], "10.0.10": ["dirpw", "Primary wave direction", "degree true"],
    "10.0.11": ["perpw", "Primary wave mean period", "s"], "10.1.0": ["dirc", "Current direction", "degree true"], "10.1.1": ["spc", "Current speed", "m s-1"],
    "10.1.2": ["ucurr", "U component of current", "m s-1"], "10.1.3": ["vcurr", "V component of current", "m s-1"],
    "10.2.0": ["ci", "Ice cover", "Proportion"], "10.2.1": ["icetk", "Ice thickness", "m"],
    "10.3.0": ["wtmp", "Water temperature", "K"], "10.3.1": ["dslm", "Deviation of sea level from mean", "m"]
  };
  // ecCodes-style names for some common surface-level combinations
  const G2SPECIAL = [
    ["0.0.0", 103, 2, "2t", "2 metre temperature"], ["0.0.6", 103, 2, "2d", "2 metre dewpoint temperature"],
    ["0.1.1", 103, 2, "2r", "2 metre relative humidity"], ["0.2.2", 103, 10, "10u", "10 metre U wind component"],
    ["0.2.3", 103, 10, "10v", "10 metre V wind component"], ["0.3.0", 1, null, "sp", "Surface pressure"],
    ["0.3.1", 101, null, "prmsl", "Pressure reduced to MSL"], ["0.3.0", 101, null, "msl", "Mean sea level pressure"]
  ];
  const G1WMO = {
    1: ["pres", "Pressure", "Pa"], 2: ["prmsl", "Pressure reduced to MSL", "Pa"], 3: ["ptend", "Pressure tendency", "Pa s-1"],
    6: ["gp", "Geopotential", "m2 s-2"], 7: ["gh", "Geopotential height", "gpm"], 8: ["h", "Geometric height", "m"],
    11: ["t", "Temperature", "K"], 12: ["vptmp", "Virtual temperature", "K"], 13: ["pt", "Potential temperature", "K"],
    15: ["tmax", "Maximum temperature", "K"], 16: ["tmin", "Minimum temperature", "K"], 17: ["td", "Dew point temperature", "K"],
    18: ["depr", "Dew point depression", "K"], 19: ["lapr", "Lapse rate", "K m-1"], 20: ["vis", "Visibility", "m"],
    31: ["wdir", "Wind direction", "degree true"], 32: ["ws", "Wind speed", "m s-1"], 33: ["u", "U component of wind", "m s-1"],
    34: ["v", "V component of wind", "m s-1"], 35: ["strf", "Stream function", "m2 s-1"], 36: ["vp", "Velocity potential", "m2 s-1"],
    39: ["w", "Vertical velocity", "Pa s-1"], 40: ["tw", "Vertical velocity (geometric)", "m s-1"], 41: ["absv", "Absolute vorticity", "s-1"],
    42: ["absd", "Absolute divergence", "s-1"], 43: ["vo", "Relative vorticity", "s-1"], 44: ["d", "Relative divergence", "s-1"],
    51: ["q", "Specific humidity", "kg kg-1"], 52: ["r", "Relative humidity", "%"], 53: ["mixr", "Humidity mixing ratio", "kg kg-1"],
    54: ["pwat", "Precipitable water", "kg m-2"], 55: ["vapp", "Vapour pressure", "Pa"], 57: ["e", "Evaporation", "kg m-2"],
    59: ["prate", "Precipitation rate", "kg m-2 s-1"], 61: ["tp", "Total precipitation", "kg m-2"], 62: ["lsp", "Large-scale precipitation", "kg m-2"],
    63: ["acpcp", "Convective precipitation", "kg m-2"], 65: ["sdwe", "Water equivalent of accumulated snow depth", "kg m-2"],
    66: ["sd", "Snow depth", "m"], 71: ["tcc", "Total cloud cover", "%"], 72: ["ccc", "Convective cloud cover", "%"],
    73: ["lcc", "Low cloud cover", "%"], 74: ["mcc", "Medium cloud cover", "%"], 75: ["hcc", "High cloud cover", "%"],
    76: ["cwat", "Cloud water", "kg m-2"], 78: ["csf", "Convective snow", "kg m-2"], 79: ["lsf", "Large-scale snow", "kg m-2"],
    80: ["wtmp", "Water temperature", "K"], 81: ["lsm", "Land-sea mask (1=land, 0=sea)", "Proportion"],
    82: ["dslm", "Deviation of sea level from mean", "m"], 83: ["sr", "Surface roughness", "m"], 84: ["al", "Albedo", "%"],
    85: ["st", "Soil temperature", "K"], 86: ["ssw", "Soil moisture content", "kg m-2"], 87: ["veg", "Vegetation", "%"],
    91: ["icec", "Ice concentration", "Proportion"], 92: ["icetk", "Ice thickness", "m"],
    100: ["swh", "Significant height of combined wind waves and swell", "m"], 101: ["mdww", "Direction of wind waves", "degree true"],
    102: ["shww", "Significant height of wind waves", "m"], 103: ["mpww", "Mean period of wind waves", "s"],
    104: ["swdir", "Direction of swell waves", "degree true"], 105: ["swell", "Significant height of swell waves", "m"],
    106: ["swper", "Mean period of swell waves", "s"], 111: ["nswrs", "Net short-wave radiation flux (surface)", "W m-2"],
    112: ["nlwrs", "Net long-wave radiation flux (surface)", "W m-2"], 113: ["nswrt", "Net short-wave radiation flux (top of atmosphere)", "W m-2"],
    114: ["nlwrt", "Net long-wave radiation flux (top of atmosphere)", "W m-2"], 121: ["lhtfl", "Latent heat flux", "W m-2"],
    122: ["shtfl", "Sensible heat flux", "W m-2"], 124: ["uflx", "Momentum flux, u component", "N m-2"], 125: ["vflx", "Momentum flux, v component", "N m-2"]
  };
  const G1ECMWF128 = {
    31: ["ci", "Sea ice area fraction", "(0 - 1)"], 34: ["sst", "Sea surface temperature", "K"], 39: ["swvl1", "Volumetric soil water layer 1", "m3 m-3"],
    49: ["10fg", "10 metre wind gust", "m s-1"], 59: ["cape", "Convective available potential energy", "J kg-1"], 60: ["pv", "Potential vorticity", "K m2 kg-1 s-1"],
    129: ["z", "Geopotential", "m2 s-2"], 130: ["t", "Temperature", "K"], 131: ["u", "U component of wind", "m s-1"], 132: ["v", "V component of wind", "m s-1"],
    133: ["q", "Specific humidity", "kg kg-1"], 134: ["sp", "Surface pressure", "Pa"], 135: ["w", "Vertical velocity", "Pa s-1"],
    137: ["tcwv", "Total column vertically-integrated water vapour", "kg m-2"], 138: ["vo", "Vorticity (relative)", "s-1"],
    139: ["stl1", "Soil temperature level 1", "K"], 141: ["sd", "Snow depth", "m of water equivalent"], 142: ["lsp", "Large-scale precipitation", "m"],
    143: ["cp", "Convective precipitation", "m"], 146: ["sshf", "Surface sensible heat flux", "J m-2"], 147: ["slhf", "Surface latent heat flux", "J m-2"],
    151: ["msl", "Mean sea level pressure", "Pa"], 155: ["d", "Divergence", "s-1"], 157: ["r", "Relative humidity", "%"],
    164: ["tcc", "Total cloud cover", "(0 - 1)"], 165: ["10u", "10 metre U wind component", "m s-1"], 166: ["10v", "10 metre V wind component", "m s-1"],
    167: ["2t", "2 metre temperature", "K"], 168: ["2d", "2 metre dewpoint temperature", "K"], 169: ["ssrd", "Surface short-wave (solar) radiation downwards", "J m-2"],
    172: ["lsm", "Land-sea mask", "(0 - 1)"], 175: ["strd", "Surface long-wave (thermal) radiation downwards", "J m-2"],
    176: ["ssr", "Surface net short-wave (solar) radiation", "J m-2"], 177: ["str", "Surface net long-wave (thermal) radiation", "J m-2"],
    186: ["lcc", "Low cloud cover", "(0 - 1)"], 187: ["mcc", "Medium cloud cover", "(0 - 1)"], 188: ["hcc", "High cloud cover", "(0 - 1)"],
    201: ["mx2t", "Maximum temperature at 2 metres", "K"], 202: ["mn2t", "Minimum temperature at 2 metres", "K"], 203: ["o3", "Ozone mass mixing ratio", "kg kg-1"],
    228: ["tp", "Total precipitation", "m"], 235: ["skt", "Skin temperature", "K"], 246: ["clwc", "Specific cloud liquid water content", "kg kg-1"],
    247: ["ciwc", "Specific cloud ice water content", "kg kg-1"], 248: ["cc", "Fraction of cloud cover", "(0 - 1)"]
  };
  const G2LEVEL = {
    1: ["surface", "Ground or water surface", ""], 2: ["cloudBase", "Cloud base level", ""], 3: ["cloudTop", "Cloud top level", ""],
    4: ["isothermZero", "0 degC isotherm", ""], 5: ["adiabaticCondensation", "Level of adiabatic condensation", ""],
    6: ["maxWind", "Maximum wind level", ""], 7: ["tropopause", "Tropopause", ""], 8: ["nominalTop", "Nominal top of the atmosphere", ""],
    9: ["seaBottom", "Sea bottom", ""], 10: ["entireAtmosphere", "Entire atmosphere", ""], 20: ["isothermal", "Isothermal level", "K"],
    100: ["isobaricInhPa", "Isobaric surface", "Pa"], 101: ["meanSea", "Mean sea level", ""], 102: ["heightAboveSea", "Specific altitude above mean sea level", "m"],
    103: ["heightAboveGround", "Specified height above ground", "m"], 104: ["sigma", "Sigma level", ""], 105: ["hybrid", "Hybrid level", ""],
    106: ["depthBelowLand", "Depth below land surface", "m"], 107: ["theta", "Isentropic (theta) level", "K"],
    108: ["pressureFromGround", "Level at specified pressure difference from ground to level", "Pa"], 109: ["potentialVorticity", "Potential vorticity surface", "K m2 kg-1 s-1"],
    111: ["eta", "Eta level", ""], 113: ["logHybrid", "Logarithmic hybrid level", ""], 114: ["snow", "Snow level", ""],
    117: ["mixedLayerDepth", "Mixed layer depth", "m"], 118: ["hybridHeight", "Hybrid height level", ""], 119: ["hybridPressure", "Hybrid pressure level", ""],
    150: ["generalVertical", "Generalized vertical height coordinate", ""], 151: ["soil", "Soil level", ""], 160: ["depthBelowSea", "Depth below sea level", "m"],
    161: ["depthBelowWaterSurface", "Depth below water surface", "m"], 162: ["lakeBottom", "Lake or river bottom", ""],
    168: ["oceanModel", "Ocean model level", ""], 174: ["seaIceTop", "Top surface of ice on sea, lake or river", ""],
    200: ["entireAtmosphere", "Entire atmosphere (considered as a single layer)", ""], 220: ["planetaryBoundaryLayer", "Planetary boundary layer", ""]
  };
  const G1LEVEL = {
    1: ["surface", "Ground or water surface", ""], 2: ["cloudBase", "Cloud base level", ""], 3: ["cloudTop", "Cloud top level", ""],
    4: ["isothermZero", "0 degC isotherm", ""], 6: ["maxWind", "Maximum wind level", ""], 7: ["tropopause", "Tropopause", ""],
    8: ["nominalTop", "Nominal top of atmosphere", ""], 9: ["seaBottom", "Sea bottom", ""], 20: ["isothermal", "Isothermal level", "1/100 K"],
    100: ["isobaricInhPa", "Isobaric surface", "hPa"], 101: ["isobaricLayer", "Layer between two isobaric surfaces", "kPa"],
    102: ["meanSea", "Mean sea level", ""], 103: ["heightAboveSea", "Specified altitude above MSL", "m"],
    104: ["heightAboveSeaLayer", "Layer between two altitudes above MSL", "hm"], 105: ["heightAboveGround", "Specified height above ground", "m"],
    106: ["heightAboveGroundLayer", "Layer between two heights above ground", "hm"], 107: ["sigma", "Sigma level", "1/10000"],
    108: ["sigmaLayer", "Layer between two sigma levels", "1/100"], 109: ["hybrid", "Hybrid level", ""], 110: ["hybridLayer", "Layer between two hybrid levels", ""],
    111: ["depthBelowLand", "Depth below land surface", "cm"], 112: ["depthBelowLandLayer", "Layer between two depths below land surface", "cm"],
    113: ["theta", "Isentropic (theta) level", "K"], 114: ["thetaLayer", "Layer between two isentropic levels", "475 K minus theta"],
    115: ["pressureFromGround", "Level at specified pressure difference from ground", "hPa"], 116: ["pressureFromGroundLayer", "Layer between two levels at pressure difference from ground", "hPa"],
    117: ["potentialVorticity", "Potential vorticity surface", "10-9 K m2 kg-1 s-1"], 119: ["eta", "Eta level", "1/10000"],
    120: ["etaLayer", "Layer between two eta levels", "1/100"], 121: ["isobaricLayerHighPrecision", "Layer between two isobaric surfaces (high precision)", "1100 hPa minus p"],
    125: ["heightAboveGroundHighPrecision", "Height above ground (high precision)", "cm"], 128: ["sigmaLayerHighPrecision", "Layer between two sigma levels (high precision)", "1.1 minus sigma"],
    141: ["isobaricLayerMixedPrecision", "Layer between two isobaric surfaces (mixed precision)", "kPa / 1100 hPa minus p"],
    160: ["depthBelowSea", "Depth below sea level", "m"], 200: ["entireAtmosphere", "Entire atmosphere (considered as a single layer)", ""],
    201: ["entireOcean", "Entire ocean (considered as a single layer)", ""]
  };
  const G1LAYER = new Set([101, 104, 106, 108, 110, 112, 114, 116, 120, 121, 128, 141]);
  const STATPROC = { 0: "avg", 1: "accum", 2: "max", 3: "min", 4: "diff", 5: "rms", 6: "sd", 7: "cov", 8: "diff", 9: "ratio" };
  const G1TIMERANGE = { 2: "range", 3: "avg", 4: "accum", 5: "diff" };

  // Time units (GRIB2 table 4.4 / GRIB1 table 4): [kind, amount, suffix]
  const TUNIT = {
    0: ["ms", 60000, "m"], 1: ["ms", 3600000, "h"], 2: ["ms", 86400000, "d"], 3: ["mon", 1, "M"], 4: ["mon", 12, "Y"], 5: ["mon", 120, "10Y"],
    6: ["mon", 360, "30Y"], 7: ["mon", 1200, "C"], 10: ["ms", 10800000, "3h"], 11: ["ms", 21600000, "6h"], 12: ["ms", 43200000, "12h"],
    13: ["ms", 1000, "s"]
  };
  const TUNIT1 = Object.assign({}, TUNIT, { 13: ["ms", 900000, "15m"], 14: ["ms", 1800000, "30m"], 254: ["ms", 1000, "s"] });

  function addTime(ms, amount, unit, table) {
    const u = (table || TUNIT)[unit];
    if (!u || !isFinite(ms) || amount === null || amount === undefined) return null;
    if (u[0] === "ms") return ms + amount * u[1];
    const d = new Date(ms);
    d.setUTCMonth(d.getUTCMonth() + amount * u[1]);
    return d.getTime();
  }
  function iso(ms) {
    if (ms === null || ms === undefined || !isFinite(ms)) return null;
    return new Date(ms).toISOString().replace(".000Z", "Z");
  }
  function stepText(v, unit, table) {
    const u = (table || TUNIT)[unit];
    return v + (u ? u[2] : "?");
  }
  function fmtNum(v) {
    if (v === null || v === undefined) return "";
    if (!isFinite(v)) return String(v);
    return String(+v.toPrecision(10));
  }

  // ------------------------------------------------------------------ Gaussian latitudes
  const gaussCache = {};
  function gaussianLatitudes(N) {
    if (gaussCache[N]) return gaussCache[N];
    const nlat = 2 * N, lats = new Float64Array(nlat);
    for (let i = 0; i < N; i++) {
      let z = Math.cos(Math.PI * (i + 0.75) / (nlat + 0.5)), z1, pp;
      for (let it = 0; it < 100; it++) {
        let p1 = 1, p2 = 0;
        for (let j = 1; j <= nlat; j++) { const p3 = p2; p2 = p1; p1 = ((2 * j - 1) * z * p2 - (j - 1) * p3) / j; }
        pp = nlat * (z * p1 - p2) / (z * z - 1);
        z1 = z; z = z1 - p1 / pp;
        if (Math.abs(z - z1) < 1e-15) break;
      }
      const lat = Math.asin(z) * 180 / Math.PI;
      lats[i] = lat; lats[nlat - 1 - i] = -lat;
    }
    gaussCache[N] = lats;
    return lats;
  }

  // ------------------------------------------------------------------ GRIB2 sections
  function g2Sec1(b, p) {
    const s = {
      centre: u16(b, p + 5), subCentre: u16(b, p + 7), tablesVersion: b[p + 9], localTablesVersion: b[p + 10],
      significanceOfReferenceTime: b[p + 11], year: u16(b, p + 12), month: b[p + 14], day: b[p + 15], hour: b[p + 16],
      minute: b[p + 17], second: b[p + 18], productionStatusOfProcessedData: b[p + 19], typeOfProcessedData: b[p + 20]
    };
    s._refMs = Date.UTC(s.year, s.month - 1, s.day, s.hour, s.minute, s.second);
    return s;
  }

  function g2Sec3(b, p, len) {
    const g = {
      sourceOfGridDefinition: b[p + 5], numberOfDataPoints: u32(b, p + 6), numberOfOctetsForOptionalList: b[p + 10],
      interpretationOfListOfNumbers: b[p + 11], gridDefinitionTemplateNumber: u16(b, p + 12)
    };
    const t = g.gridDefinitionTemplateNumber;
    const earth = () => {
      g.shapeOfTheEarth = b[p + 14]; g.scaleFactorOfRadiusOfSphericalEarth = b[p + 15]; g.scaledValueOfRadiusOfSphericalEarth = u32(b, p + 16);
      g.scaleFactorOfEarthMajorAxis = b[p + 20]; g.scaledValueOfEarthMajorAxis = u32(b, p + 21);
      g.scaleFactorOfEarthMinorAxis = b[p + 25]; g.scaledValueOfEarthMinorAxis = u32(b, p + 26);
    };
    const deg = (v) => v / 1000000;
    if (t === 0 || t === 1 || t === 40 || t === 41) {
      earth();
      g.Ni = u32(b, p + 30); g.Nj = u32(b, p + 34); g.basicAngleOfTheInitialProductionDomain = u32(b, p + 38); g.subdivisionsOfBasicAngle = u32(b, p + 42);
      const ba = g.basicAngleOfTheInitialProductionDomain, sd = g.subdivisionsOfBasicAngle;
      const conv = (ba === 0 || ba === MISS32 || sd === 0 || sd === MISS32) ? deg : (v) => v * ba / sd;
      g.latitudeOfFirstGridPoint = s32(b, p + 46); g.longitudeOfFirstGridPoint = s32(b, p + 50); g.resolutionAndComponentFlags = b[p + 54];
      g.latitudeOfLastGridPoint = s32(b, p + 55); g.longitudeOfLastGridPoint = s32(b, p + 59);
      g.iDirectionIncrement = u32(b, p + 63);
      if (t === 40 || t === 41) g.N = u32(b, p + 67); else g.jDirectionIncrement = u32(b, p + 67);
      g.scanningMode = b[p + 71];
      g.latitudeOfFirstGridPointInDegrees = conv(g.latitudeOfFirstGridPoint);
      g.longitudeOfFirstGridPointInDegrees = conv(g.longitudeOfFirstGridPoint);
      g.latitudeOfLastGridPointInDegrees = conv(g.latitudeOfLastGridPoint);
      g.longitudeOfLastGridPointInDegrees = conv(g.longitudeOfLastGridPoint);
      if (g.iDirectionIncrement !== MISS32 && (g.resolutionAndComponentFlags & 0x20)) g.iDirectionIncrementInDegrees = conv(g.iDirectionIncrement);
      if (g.jDirectionIncrement !== undefined && g.jDirectionIncrement !== MISS32 && (g.resolutionAndComponentFlags & 0x10)) g.jDirectionIncrementInDegrees = conv(g.jDirectionIncrement);
      if (t === 1 || t === 41) {
        g.latitudeOfSouthernPole = s32(b, p + 72); g.longitudeOfSouthernPole = s32(b, p + 76); g.angleOfRotation = f32(b, p + 80);
        g.latitudeOfSouthernPoleInDegrees = conv(g.latitudeOfSouthernPole); g.longitudeOfSouthernPoleInDegrees = conv(g.longitudeOfSouthernPole);
      }
      g._kind = (t === 0) ? "regular_ll" : (t === 1) ? "rotated_ll" : (t === 40) ? "regular_gg" : "rotated_gg";
      if (g.Ni === MISS32) g._kind = (t === 40 || t === 41) ? "reduced_gg" : "reduced_ll";
      g._lat1 = g.latitudeOfFirstGridPointInDegrees; g._lon1 = g.longitudeOfFirstGridPointInDegrees;
      g._lat2 = g.latitudeOfLastGridPointInDegrees; g._lon2 = g.longitudeOfLastGridPointInDegrees;
      g._di = g.iDirectionIncrementInDegrees; g._dj = g.jDirectionIncrementInDegrees;
      g._ni = g.Ni; g._nj = g.Nj; g._scan = g.scanningMode;
    } else if (t === 10) {
      earth();
      g.Ni = u32(b, p + 30); g.Nj = u32(b, p + 34); g.latitudeOfFirstGridPoint = s32(b, p + 38); g.longitudeOfFirstGridPoint = s32(b, p + 42);
      g.resolutionAndComponentFlags = b[p + 46]; g.LaD = s32(b, p + 47); g.latitudeOfLastGridPoint = s32(b, p + 51); g.longitudeOfLastGridPoint = s32(b, p + 55);
      g.scanningMode = b[p + 59]; g.orientationOfTheGrid = u32(b, p + 60); g.Di = u32(b, p + 64); g.Dj = u32(b, p + 68);
      g._kind = "mercator"; g._ni = g.Ni; g._nj = g.Nj; g._scan = g.scanningMode;
    } else if (t === 20 || t === 30 || t === 31) {
      earth();
      g.Nx = u32(b, p + 30); g.Ny = u32(b, p + 34); g.latitudeOfFirstGridPoint = s32(b, p + 38); g.longitudeOfFirstGridPoint = s32(b, p + 42);
      g.resolutionAndComponentFlags = b[p + 46]; g.LaD = s32(b, p + 47); g.LoV = s32(b, p + 51); g.Dx = u32(b, p + 55); g.Dy = u32(b, p + 59);
      g.projectionCentreFlag = b[p + 63]; g.scanningMode = b[p + 64];
      if (t !== 20) { g.Latin1 = s32(b, p + 65); g.Latin2 = s32(b, p + 69); g.latitudeOfSouthernPole = s32(b, p + 73); g.longitudeOfSouthernPole = s32(b, p + 77); }
      g._kind = t === 20 ? "polar_stereographic" : t === 30 ? "lambert" : "albers";
      g._ni = g.Nx; g._nj = g.Ny; g._scan = g.scanningMode;
    } else if (t === 90) {
      earth();
      g.Nx = u32(b, p + 30); g.Ny = u32(b, p + 34); g.latitudeOfSubSatellitePoint = s32(b, p + 38); g.longitudeOfSubSatellitePoint = s32(b, p + 42);
      g.resolutionAndComponentFlags = b[p + 46]; g.dx = u32(b, p + 47); g.dy = u32(b, p + 51); g.Xp = u32(b, p + 55); g.Yp = u32(b, p + 59);
      g.scanningMode = b[p + 63]; g.orientationOfTheGrid = u32(b, p + 64); g.Nr = u32(b, p + 68); g.Xo = u32(b, p + 72); g.Yo = u32(b, p + 76);
      g._kind = "space_view"; g._ni = g.Nx; g._nj = g.Ny; g._scan = g.scanningMode;
    } else {
      g._kind = "unsupported";
    }
    if (g.numberOfOctetsForOptionalList > 0 && g._nj > 0 && g._nj !== MISS32) {
      const n = g.numberOfOctetsForOptionalList, start = p + len - g._nj * n;
      if (start > p + 14) {
        const pl = []; for (let i = 0; i < g._nj; i++) { let v = 0; for (let k = 0; k < n; k++) v = v * 256 + b[start + i * n + k]; pl.push(v); }
        g._pl = pl;
      }
    }
    return g;
  }

  function scaled(sf, sv) {
    if (sf === null || sv === null) return null;
    return sf === 0 ? sv : sv * cpow(-sf, 10);
  }
  function g2Sec4(b, p, len) {
    const s = { NV: u16(b, p + 5), productDefinitionTemplateNumber: u16(b, p + 7), parameterCategory: b[p + 9], parameterNumber: b[p + 10] };
    const t = s.productDefinitionTemplateNumber;
    let h = null;
    if ((t >= 0 && t <= 15) || t === 60 || t === 61) h = 0;
    else if (t >= 40 && t <= 43) { h = 2; s.constituentType = u16(b, p + 11); }
    if (h === null) return s;
    const q = p + h;
    s.typeOfGeneratingProcess = b[q + 11]; s.backgroundProcess = b[q + 12]; s.generatingProcessIdentifier = b[q + 13];
    s.hoursAfterDataCutoff = u16(b, q + 14); s.minutesAfterDataCutoff = b[q + 16];
    s.indicatorOfUnitOfTimeRange = b[q + 17]; s.forecastTime = s32(b, q + 18);
    const lev = (o) => { const raw = u32(b, o + 2); return { type: b[o], sf: b[o + 1] === 255 ? null : s8(b, o + 1), sv: raw === MISS32 ? null : s32(b, o + 2) }; };
    const l1 = lev(q + 22), l2 = lev(q + 28);
    s.typeOfFirstFixedSurface = l1.type; s.scaleFactorOfFirstFixedSurface = l1.sf; s.scaledValueOfFirstFixedSurface = l1.sv;
    s.typeOfSecondFixedSurface = l2.type; s.scaleFactorOfSecondFixedSurface = l2.sf; s.scaledValueOfSecondFixedSurface = l2.sv;
    let endOff = null;
    const e = q + 34;
    if (t === 1 || t === 11 || t === 60 || t === 61) {
      s.typeOfEnsembleForecast = b[e]; s.perturbationNumber = b[e + 1]; s.numberOfForecastsInEnsemble = b[e + 2];
      if (t === 11) endOff = e + 3;
      if (t === 61) endOff = e + 3 + 9; // model version date then end time
    } else if (t === 2 || t === 12) {
      s.derivedForecast = b[e]; s.numberOfForecastsInEnsemble = b[e + 1]; if (t === 12) endOff = e + 2;
    } else if (t === 5 || t === 9) {
      s.forecastProbabilityNumber = b[e]; s.totalNumberOfForecastProbabilities = b[e + 1]; s.probabilityType = b[e + 2];
      s.scaleFactorOfLowerLimit = s8(b, e + 3); s.scaledValueOfLowerLimit = s32(b, e + 4);
      s.scaleFactorOfUpperLimit = s8(b, e + 8); s.scaledValueOfUpperLimit = s32(b, e + 9);
      if (t === 9) endOff = e + 13;
    } else if (t === 6 || t === 10) {
      s.percentileValue = b[e]; if (t === 10) endOff = e + 1;
    } else if (t === 8 || t === 42) {
      endOff = e;
    } else if (t === 15) {
      s.statisticalProcess = b[e]; s.spatialProcessing = b[e + 1]; s.numberOfPointsUsed = b[e + 2];
    }
    if (endOff !== null && endOff + 12 <= p + len) {
      const o = endOff;
      s.yearOfEndOfOverallTimeInterval = u16(b, o); s.monthOfEndOfOverallTimeInterval = b[o + 2]; s.dayOfEndOfOverallTimeInterval = b[o + 3];
      s.hourOfEndOfOverallTimeInterval = b[o + 4]; s.minuteOfEndOfOverallTimeInterval = b[o + 5]; s.secondOfEndOfOverallTimeInterval = b[o + 6];
      s.numberOfTimeRanges = b[o + 7]; s.numberOfMissingInStatisticalProcess = u32(b, o + 8);
      s._endMs = Date.UTC(s.yearOfEndOfOverallTimeInterval, s.monthOfEndOfOverallTimeInterval - 1, s.dayOfEndOfOverallTimeInterval,
        s.hourOfEndOfOverallTimeInterval, s.minuteOfEndOfOverallTimeInterval, s.secondOfEndOfOverallTimeInterval);
      const r = o + 12;
      if (s.numberOfTimeRanges >= 1 && r + 12 <= p + len) {
        s.typeOfStatisticalProcessing = b[r]; s.typeOfTimeIncrement = b[r + 1]; s.indicatorOfUnitForTimeRange = b[r + 2];
        s.lengthOfTimeRange = u32(b, r + 3); s.indicatorOfUnitForTimeIncrement = b[r + 7]; s.timeIncrement = u32(b, r + 8);
      }
    }
    return s;
  }

  function g2Sec5(b, p, len) {
    const s = { numberOfValues: u32(b, p + 5), dataRepresentationTemplateNumber: u16(b, p + 9) };
    const t = s.dataRepresentationTemplateNumber;
    if ([0, 1, 2, 3, 40, 41, 42, 61, 40000, 40010].includes(t)) {
      s.referenceValue = f32(b, p + 11); s.binaryScaleFactor = s16(b, p + 15); s.decimalScaleFactor = s16(b, p + 17);
      s.bitsPerValue = b[p + 19]; s.typeOfOriginalFieldValues = b[p + 20];
    }
    if (t === 2 || t === 3) {
      s.groupSplittingMethodUsed = b[p + 21]; s.missingValueManagementUsed = b[p + 22];
      s.primaryMissingValueSubstitute = s.typeOfOriginalFieldValues === 0 ? f32(b, p + 23) : u32(b, p + 23);
      s.secondaryMissingValueSubstitute = s.typeOfOriginalFieldValues === 0 ? f32(b, p + 27) : u32(b, p + 27);
      s.numberOfGroupsOfDataValues = u32(b, p + 31); s.referenceForGroupWidths = b[p + 35]; s.numberOfBitsUsedForTheGroupWidths = b[p + 36];
      s.referenceForGroupLengths = u32(b, p + 37); s.lengthIncrementForTheGroupLengths = b[p + 41]; s.trueLengthOfLastGroup = u32(b, p + 42);
      s.numberOfBitsForScaledGroupLengths = b[p + 46];
      if (t === 3) { s.orderOfSpatialDifferencing = b[p + 47]; s.numberOfOctetsExtraDescriptors = b[p + 48]; }
    } else if (t === 4) {
      s.precision = b[p + 11];
    } else if (t === 40 || t === 40000) {
      s.typeOfCompressionUsed = b[p + 21]; s.targetCompressionRatio = b[p + 22];
    } else if (t === 42) {
      s.ccsdsFlags = b[p + 21]; s.ccsdsBlockSize = b[p + 22]; s.ccsdsRsi = u16(b, p + 23);
    } else if (t === 61) {
      s.preProcessingParameter = f32(b, p + 21);
    }
    return s;
  }

  // ------------------------------------------------------------------ scanning
  function parseGrib2(b, start, total, msgIndex, out) {
    const discipline = b[start + 6];
    const end = start + total - 4;
    let p = start + 16;
    let sec1 = null, sec2len = 0, sec3 = null, sec4 = null, sec5 = null, bitmap = null, lastBitmap = null, sec6 = null;
    let fieldInMsg = 0;
    while (p < end) {
      if (is7777(b, p)) break;
      const len = u32(b, p), num = b[p + 4];
      if (len < 5 || p + len > end) throw new Error("GRIB2 message " + (msgIndex + 1) + " has a bad section length (corrupt or truncated file)");
      if (num === 1) sec1 = g2Sec1(b, p);
      else if (num === 2) sec2len = len;
      else if (num === 3) sec3 = g2Sec3(b, p, len);
      else if (num === 4) sec4 = g2Sec4(b, p, len);
      else if (num === 5) sec5 = g2Sec5(b, p, len);
      else if (num === 6) {
        const ind = b[p + 5];
        sec6 = { bitMapIndicator: ind };
        if (ind === 0) { bitmap = { off: p + 6, len: len - 6 }; lastBitmap = bitmap; }
        else if (ind === 254) { bitmap = lastBitmap; if (!bitmap) sec6._error = "it refers to a previously defined bitmap that does not exist"; }
        else if (ind === 255) bitmap = null;
        else { bitmap = null; sec6._error = "it uses predefined bitmap " + ind + ", which is not supported"; }
      } else if (num === 7) {
        out.push({
          edition: 2, msgIndex, fieldInMsg: fieldInMsg++, msgOffset: start, msgLength: total, discipline,
          sec1, sec2len, sec3, sec4, sec5, sec6, bitmap, dataOff: p + 5, dataEnd: p + len
        });
      }
      p += len;
    }
  }

  function parseGrib1(b, start, msgIndex, out, fileLen) {
    let total = u24(b, start + 4);
    const pds = start + 8, pdsLen = u24(b, pds);
    const flag = b[pds + 7];
    let p = pds + pdsLen;
    let gds = null, gdsOff = 0, bmsOff = 0;
    if (flag & 0x80) { gdsOff = p; p += u24(b, p); }
    if (flag & 0x40) { bmsOff = p; p += u24(b, p); }
    const bdsOff = p;
    let bdsLen = u24(b, bdsOff);
    if (total & 0x800000) { // ECMWF large-message convention
      total = (total & 0x7fffff) * 120;
      if (bdsLen < 120) { total = total - bdsLen + 4; bdsLen = total - 4 - (bdsOff - start); }
    }
    if (start + total > fileLen) throw new Error("GRIB1 message " + (msgIndex + 1) + " is truncated");
    const s1 = {
      gribTablesVersionNo: b[pds + 3], centre: b[pds + 4], generatingProcessIdentifier: b[pds + 5], gridDefinition: b[pds + 6],
      section1Flags: flag, indicatorOfParameter: b[pds + 8], indicatorOfTypeOfLevel: b[pds + 9],
      level: u16(b, pds + 10), topLevel: b[pds + 10], bottomLevel: b[pds + 11],
      yearOfCentury: b[pds + 12], month: b[pds + 13], day: b[pds + 14], hour: b[pds + 15], minute: b[pds + 16],
      unitOfTimeRange: b[pds + 17], P1: b[pds + 18], P2: b[pds + 19], timeRangeIndicator: b[pds + 20],
      numberIncludedInAverage: u16(b, pds + 21), numberMissingFromAveragesOrAccumulations: b[pds + 23],
      centuryOfReferenceTimeOfData: b[pds + 24], subCentre: b[pds + 25], decimalScaleFactor: s16(b, pds + 26), section1Length: pdsLen
    };
    if (pdsLen > 40) s1.localDefinitionNumber = b[pds + 40];
    s1.year = (s1.centuryOfReferenceTimeOfData - 1) * 100 + s1.yearOfCentury;
    s1._refMs = Date.UTC(s1.year, s1.month - 1, s1.day, s1.hour, s1.minute);
    if (gdsOff) gds = g1Gds(b, gdsOff);
    let bms = null;
    if (bmsOff) {
      const L = u24(b, bmsOff);
      bms = { section3Length: L, numberOfUnusedBitsAtEndOfSection3: b[bmsOff + 3], tableReference: u16(b, bmsOff + 4), _off: bmsOff + 6, _len: L - 6 };
    }
    const f4 = b[bdsOff + 3];
    const s4 = {
      section4Length: bdsLen, dataFlag: f4 >> 4, unusedBitsInBinaryData: f4 & 15,
      binaryScaleFactor: s16(b, bdsOff + 4), referenceValue: ibm32(b, bdsOff + 6), bitsPerValue: b[bdsOff + 10],
      sphericalHarmonics: (f4 >> 7) & 1, complexPacking: (f4 >> 6) & 1, integerPointValues: (f4 >> 5) & 1, additionalFlagPresent: (f4 >> 4) & 1
    };
    if (!is7777(b, start + total - 4)) throw new Error("GRIB1 message " + (msgIndex + 1) + " does not end with 7777 (corrupt file)");
    out.push({ edition: 1, msgIndex, fieldInMsg: 0, msgOffset: start, msgLength: total, sec1: s1, sec2: gds, sec3: bms, sec4: s4, bdsOff, bdsEnd: bdsOff + bdsLen });
    return total;
  }

  function g1Gds(b, o) {
    const g = { section2Length: u24(b, o), numberOfVerticalCoordinateValues: b[o + 3], pvlLocation: b[o + 4], dataRepresentationType: b[o + 5] };
    const t = g.dataRepresentationType;
    const deg = (v) => v / 1000;
    if ([0, 4, 10, 14, 20, 24, 30, 34].includes(t)) {
      g.Ni = u16(b, o + 6); g.Nj = u16(b, o + 8); g.latitudeOfFirstGridPoint = s24(b, o + 10); g.longitudeOfFirstGridPoint = s24(b, o + 13);
      g.resolutionAndComponentFlags = b[o + 16]; g.latitudeOfLastGridPoint = s24(b, o + 17); g.longitudeOfLastGridPoint = s24(b, o + 20);
      g.iDirectionIncrement = u16(b, o + 23);
      if (t === 4 || t === 14 || t === 24 || t === 34) g.N = u16(b, o + 25); else g.jDirectionIncrement = u16(b, o + 25);
      g.scanningMode = b[o + 27];
      if (t === 10 || t === 14 || t === 30 || t === 34) {
        g.latitudeOfSouthernPole = s24(b, o + 32); g.longitudeOfSouthernPole = s24(b, o + 35); g.angleOfRotationInDegrees = ibm32(b, o + 38);
        g.latitudeOfSouthernPoleInDegrees = deg(g.latitudeOfSouthernPole); g.longitudeOfSouthernPoleInDegrees = deg(g.longitudeOfSouthernPole);
      }
      g.latitudeOfFirstGridPointInDegrees = deg(g.latitudeOfFirstGridPoint); g.longitudeOfFirstGridPointInDegrees = deg(g.longitudeOfFirstGridPoint);
      g.latitudeOfLastGridPointInDegrees = deg(g.latitudeOfLastGridPoint); g.longitudeOfLastGridPointInDegrees = deg(g.longitudeOfLastGridPoint);
      if ((g.resolutionAndComponentFlags & 0x80) && g.iDirectionIncrement !== 65535) g.iDirectionIncrementInDegrees = deg(g.iDirectionIncrement);
      if ((g.resolutionAndComponentFlags & 0x80) && g.jDirectionIncrement !== undefined && g.jDirectionIncrement !== 65535) g.jDirectionIncrementInDegrees = deg(g.jDirectionIncrement);
      const gauss = (t === 4 || t === 14 || t === 24 || t === 34);
      const rot = (t === 10 || t === 14 || t === 30 || t === 34);
      g._kind = gauss ? (rot ? "rotated_gg" : "regular_gg") : (rot ? "rotated_ll" : "regular_ll");
      if (g.Ni === 65535) g._kind = gauss ? "reduced_gg" : "reduced_ll";
      g._lat1 = g.latitudeOfFirstGridPointInDegrees; g._lon1 = g.longitudeOfFirstGridPointInDegrees;
      g._lat2 = g.latitudeOfLastGridPointInDegrees; g._lon2 = g.longitudeOfLastGridPointInDegrees;
      g._di = g.iDirectionIncrementInDegrees; g._dj = g.jDirectionIncrementInDegrees;
      g._ni = g.Ni === 65535 ? MISS32 : g.Ni; g._nj = g.Nj; g._scan = g.scanningMode;
    } else if (t === 1) {
      g.Ni = u16(b, o + 6); g.Nj = u16(b, o + 8); g.latitudeOfFirstGridPoint = s24(b, o + 10); g.longitudeOfFirstGridPoint = s24(b, o + 13);
      g.resolutionAndComponentFlags = b[o + 16]; g.latitudeOfLastGridPoint = s24(b, o + 17); g.longitudeOfLastGridPoint = s24(b, o + 20);
      g.Latin = s24(b, o + 23); g.scanningMode = b[o + 27]; g.Di = u24(b, o + 28); g.Dj = u24(b, o + 31);
      g._kind = "mercator"; g._ni = g.Ni; g._nj = g.Nj; g._scan = g.scanningMode;
    } else if (t === 3 || t === 5 || t === 13) {
      g.Nx = u16(b, o + 6); g.Ny = u16(b, o + 8); g.latitudeOfFirstGridPoint = s24(b, o + 10); g.longitudeOfFirstGridPoint = s24(b, o + 13);
      g.resolutionAndComponentFlags = b[o + 16]; g.LoV = s24(b, o + 17); g.DxInMetres = u24(b, o + 20); g.DyInMetres = u24(b, o + 23);
      g.projectionCentreFlag = b[o + 26]; g.scanningMode = b[o + 27];
      if (t !== 5) { g.Latin1 = s24(b, o + 28); g.Latin2 = s24(b, o + 31); g.latitudeOfSouthernPole = s24(b, o + 34); g.longitudeOfSouthernPole = s24(b, o + 37); }
      g._kind = t === 5 ? "polar_stereographic" : "lambert"; g._ni = g.Nx; g._nj = g.Ny; g._scan = g.scanningMode;
    } else if (t === 90) {
      g.Nx = u16(b, o + 6); g.Ny = u16(b, o + 8); g.latitudeOfSubSatellitePoint = s24(b, o + 10); g.longitudeOfSubSatellitePoint = s24(b, o + 13);
      g.resolutionAndComponentFlags = b[o + 16]; g.dx = u24(b, o + 17); g.dy = u24(b, o + 20); g.Xp = u16(b, o + 23); g.Yp = u16(b, o + 25);
      g.scanningMode = b[o + 27];
      g._kind = "space_view"; g._ni = g.Nx; g._nj = g.Ny; g._scan = g.scanningMode;
    } else if (t === 50 || t === 60 || t === 70 || t === 80) {
      g._kind = "spherical_harmonics";
    } else g._kind = "unsupported";
    if (g._kind === "reduced_gg" || g._kind === "reduced_ll") {
      const NV = g.numberOfVerticalCoordinateValues, pvl = g.pvlLocation;
      if (pvl !== 255 && pvl > 0) {
        const plOff = o + pvl - 1 + 4 * NV;
        const pl = []; for (let i = 0; i < g._nj; i++) pl.push(u16(b, plOff + 2 * i));
        g._pl = pl;
      }
    }
    if (g._ni !== undefined && g._ni !== MISS32) g.numberOfDataPoints = g._ni * g._nj;
    else if (g._pl) g.numberOfDataPoints = g._pl.reduce((a, c) => a + c, 0);
    return g;
  }

  function scanMessages(b) {
    const fields = [], warnings = [];
    let pos = 0, msgIndex = 0;
    const n = b.length;
    while (pos + 8 <= n) {
      let i = pos;
      while (i + 8 <= n && !isGRIBAt(b, i)) i++;
      if (i + 8 > n) break;
      const ed = b[i + 7];
      try {
        if (ed === 2) {
          if (i + 16 > n) throw new Error("truncated GRIB2 header");
          const total = u64(b, i + 8);
          if (total < 20 || i + total > n) throw new Error("GRIB2 message " + (msgIndex + 1) + " at byte " + i + " is truncated (needs " + total + " bytes)");
          if (!is7777(b, i + total - 4)) throw new Error("GRIB2 message " + (msgIndex + 1) + " does not end with 7777");
          parseGrib2(b, i, total, msgIndex, fields);
          pos = i + total;
        } else if (ed === 1) {
          const total = parseGrib1(b, i, msgIndex, fields, n);
          pos = i + total;
        } else { pos = i + 4; continue; }
        msgIndex++;
      } catch (e) {
        warnings.push(e.message);
        pos = i + 4;
        msgIndex++;
      }
    }
    return { fields, warnings, messages: msgIndex };
  }

  // ------------------------------------------------------------------ PNG
  async function decodePng(bytes, ctx) {
    const sig = [137, 80, 78, 71, 13, 10, 26, 10];
    for (let i = 0; i < 8; i++) if (bytes[i] !== sig[i]) throw new Error("the PNG-packed data is not a valid PNG stream");
    let p = 8, w = 0, h = 0, depth = 0, ctype = 0, interlace = 0;
    const idat = [];
    let idatLen = 0;
    while (p + 8 <= bytes.length) {
      const len = u32(bytes, p);
      const type = String.fromCharCode(bytes[p + 4], bytes[p + 5], bytes[p + 6], bytes[p + 7]);
      const d = p + 8;
      if (type === "IHDR") { w = u32(bytes, d); h = u32(bytes, d + 4); depth = bytes[d + 8]; ctype = bytes[d + 9]; interlace = bytes[d + 12]; }
      else if (type === "IDAT") { idat.push(bytes.subarray(d, d + len)); idatLen += len; }
      else if (type === "IEND") break;
      p = d + len + 4;
    }
    if (interlace) throw new Error("interlaced PNG data is not supported");
    const ch = { 0: 1, 2: 3, 4: 2, 6: 4 }[ctype];
    if (!ch) throw new Error("PNG colour type " + ctype + " is not supported in GRIB");
    const all = new Uint8Array(idatLen);
    let q = 0; for (const c of idat) { all.set(c, q); q += c.length; }
    const fflate = await getFflate(ctx);
    const raw = fflate.unzlibSync(all);
    const bitsPP = ch * depth, bpp = Math.max(1, bitsPP >> 3), rowBytes = Math.ceil(w * bitsPP / 8);
    if (raw.length < h * (rowBytes + 1)) throw new Error("the PNG image data is truncated");
    const img = new Uint8Array(h * rowBytes);
    let prev = new Uint8Array(rowBytes);
    for (let y = 0; y < h; y++) {
      const ft = raw[y * (rowBytes + 1)], src = raw.subarray(y * (rowBytes + 1) + 1, (y + 1) * (rowBytes + 1));
      const cur = img.subarray(y * rowBytes, (y + 1) * rowBytes);
      for (let x = 0; x < rowBytes; x++) {
        const a = x >= bpp ? cur[x - bpp] : 0, up = prev[x], c = x >= bpp ? prev[x - bpp] : 0;
        let v = src[x];
        if (ft === 1) v += a; else if (ft === 2) v += up; else if (ft === 3) v += (a + up) >> 1;
        else if (ft === 4) { const pa = Math.abs(up - c), pb = Math.abs(a - c), pc = Math.abs(a + up - 2 * c); v += (pa <= pb && pa <= pc) ? a : (pb <= pc ? up : c); }
        cur[x] = v & 255;
      }
      prev = cur;
    }
    const out = new Float64Array(w * h);
    if (bitsPP < 8) {
      const mask = (1 << depth) - 1;
      for (let y = 0, k = 0; y < h; y++) for (let x = 0; x < w; x++, k++) {
        const bit = x * depth; out[k] = (img[y * rowBytes + (bit >> 3)] >> (8 - depth - (bit & 7))) & mask;
      }
    } else {
      for (let y = 0, k = 0; y < h; y++) for (let x = 0; x < w; x++, k++) {
        let v = 0; const o = y * rowBytes + x * bpp; for (let j = 0; j < bpp; j++) v = v * 256 + img[o + j];
        out[k] = v;
      }
    }
    return out;
  }

  // ------------------------------------------------------------------ JPEG 2000 (OpenJPEG wasm, loaded lazily)
  let opjPromise = null;
  function loadOpenJpeg(ctx) {
    if (!opjPromise) {
      opjPromise = (async () => {
        if (!window.OpenJPEGWASM) {
          if (!ctx || !ctx.loadScript) throw new Error("no script loader available");
          await ctx.loadScript(OPJ_BASE + "openjpegwasm_decode.js", () => window.OpenJPEGWASM);
        }
        return await window.OpenJPEGWASM({ locateFile: (f) => (f.endsWith(".wasm") ? OPJ_BASE + f : f) });
      })();
      opjPromise.catch(() => { opjPromise = null; });
    }
    return opjPromise;
  }
  async function decodeJpeg2000(bytes, ctx, expected) {
    let mod;
    try { mod = await loadOpenJpeg(ctx); }
    catch (e) { throw new Error("the JPEG 2000 decoder (OpenJPEG) could not be loaded from the CDN: " + (e && e.message ? e.message : e)); }
    const dec = new mod.J2KDecoder();
    try {
      const enc = dec.getEncodedBuffer(bytes.length);
      enc.set(bytes);
      dec.decode();
      const fi = dec.getFrameInfo();
      if (fi.bitsPerSample > 16) throw new Error(`JPEG 2000 data with ${fi.bitsPerSample} bits per value cannot be decoded by the browser JPEG 2000 decoder (it supports up to 16 bits); repack with ecCodes, e.g. grib_set -r -s packingType=grid_simple`);
      const n = fi.width * fi.height;
      const buf = dec.getDecodedBuffer();
      const bytesPer = Math.round(buf.length / (n * (fi.componentCount || 1)));
      const out = new Float64Array(n);
      const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
      for (let i = 0; i < n; i++) {
        out[i] = bytesPer === 1 ? buf[i] : bytesPer === 2 ? dv.getUint16(2 * i, true) : dv.getUint32(4 * i, true);
      }
      if (n !== expected) throw new Error("the JPEG 2000 image has " + n + " samples but " + expected + " were expected");
      return { values: out, bitsPerSample: fi.bitsPerSample };
    } finally { if (dec.delete) dec.delete(); }
  }

  // ------------------------------------------------------------------ CCSDS / AEC (libaec-compatible)
  function decodeCcsds(b, off, end, nbits, blockSize, rsi, flags, count) {
    if (flags & 1) throw new Error("signed CCSDS data is not supported");
    const pp = !!(flags & 8), padRsi = !!(flags & 32), restricted = !!(flags & 16);
    let idLen;
    if (nbits > 16) idLen = 5; else if (nbits > 8) idLen = 4; else if (restricted && nbits <= 4) idLen = nbits <= 2 ? 1 : 2; else idLen = 3;
    const uncompId = (1 << idLen) - 1;
    const xmax = 2 ** nbits - 1, med = Math.floor(xmax / 2) + 1;
    const out = new Float64Array(count);
    const br = new BitReader(b, off, end, true);
    const J = blockSize, rsiSamples = rsi * J;
    const fs = () => { let c = 0; while (br.read(1) === 0) { c++; if (c > 1e7) throw new Error("corrupt CCSDS stream"); } return c; };
    const buf = new Float64Array(rsiSamples);
    let k = 0;
    while (k < count) {
      let n = 0; // samples in this RSI buffer
      while (n < rsiSamples && k + n < count) {
        const ref = (pp && n === 0) ? 1 : 0;
        const id = br.read(idLen);
        if (id === 0) {
          const ext = br.read(1);
          if (ref) buf[n++] = br.read(nbits);
          if (ext === 1) { // second extension
            let i = ref;
            while (i < J) {
              const m = fs();
              let s = 0; while ((s + 1) * (s + 2) / 2 <= m) s++;
              const d1 = m - s * (s + 1) / 2;
              if ((i & 1) === 0) { buf[n++] = s - d1; i++; }
              buf[n++] = d1; i++;
            }
          } else { // zero blocks
            let zb = fs() + 1;
            if (zb === 5) {
              const bUsed = Math.floor((n - ref) / J);
              zb = Math.min(rsi - bUsed, 64 - (bUsed % 64));
            } else if (zb > 5) zb--;
            const z = zb * J - ref;
            for (let i = 0; i < z; i++) buf[n++] = 0;
          }
        } else if (id === uncompId) {
          for (let i = 0; i < J; i++) buf[n++] = br.read(nbits);
        } else {
          const kk = id - 1;
          if (ref) buf[n++] = br.read(nbits);
          const m = J - ref, start = n;
          for (let i = 0; i < m; i++) buf[n++] = fs() * 2 ** kk;
          if (kk > 0) for (let i = 0; i < m; i++) buf[start + i] += br.read(kk);
        }
      }
      const use = Math.min(n, count - k, rsiSamples);
      if (pp) {
        let x = buf[0];
        out[k] = x;
        for (let i = 1; i < use; i++) {
          const d = buf[i], half = Math.floor(d / 2) + (d % 2);
          if (x < med) { if (half <= x) x = (d % 2) ? x - half : x + half; else x = d; }
          else { if (half <= xmax - x) x = (d % 2) ? x - half : x + half; else x = xmax - d; }
          out[k + i] = x;
        }
      } else {
        for (let i = 0; i < use; i++) out[k + i] = buf[i];
      }
      k += use;
      if (padRsi) br.align();
    }
    return out;
  }

  // ------------------------------------------------------------------ complex packing (GRIB2 5.2 / 5.3)
  function decodeComplex(b, off, end, s5, nvals) {
    const nb = s5.bitsPerValue, ng = s5.numberOfGroupsOfDataValues, mvm = s5.missingValueManagementUsed;
    const br = new BitReader(b, off, end);
    let ival1 = 0, ival2 = 0, minsd = 0;
    const order = s5.dataRepresentationTemplateNumber === 3 ? s5.orderOfSpatialDifferencing : 0;
    if (order > 0) {
      const nd = s5.numberOfOctetsExtraDescriptors * 8;
      ival1 = br.read(nd);
      if (order === 2) ival2 = br.read(nd);
      const sign = br.read(1);
      minsd = br.read(nd - 1);
      if (sign) minsd = -minsd;
    }
    const gref = new Float64Array(ng), gwidth = new Float64Array(ng), glen = new Float64Array(ng);
    for (let i = 0; i < ng; i++) gref[i] = br.read(nb);
    br.align();
    for (let i = 0; i < ng; i++) gwidth[i] = br.read(s5.numberOfBitsUsedForTheGroupWidths) + s5.referenceForGroupWidths;
    br.align();
    for (let i = 0; i < ng; i++) glen[i] = br.read(s5.numberOfBitsForScaledGroupLengths) * s5.lengthIncrementForTheGroupLengths + s5.referenceForGroupLengths;
    br.align();
    if (ng > 0) glen[ng - 1] = s5.trueLengthOfLastGroup;
    let tot = 0; for (let i = 0; i < ng; i++) tot += glen[i];
    if (tot !== nvals) throw new Error("complex packing group lengths add up to " + tot + " values but " + nvals + " were expected");
    const X = new Float64Array(nvals);
    const miss = mvm ? new Uint8Array(nvals) : null;
    const gmiss1 = 2 ** nb - 1, gmiss2 = 2 ** nb - 2;
    let k = 0;
    for (let g = 0; g < ng; g++) {
      const w = gwidth[g], L = glen[g], r = gref[g];
      if (w === 0) {
        let m = 0;
        if (mvm === 1 && r === gmiss1) m = 1;
        else if (mvm === 2 && r === gmiss1) m = 1;
        else if (mvm === 2 && r === gmiss2) m = 2;
        for (let i = 0; i < L; i++, k++) { X[k] = r; if (m) miss[k] = m; }
      } else {
        const m1 = 2 ** w - 1, m2 = 2 ** w - 2;
        for (let i = 0; i < L; i++, k++) {
          const v = br.read(w);
          if (mvm >= 1 && v === m1) miss[k] = 1;
          else if (mvm === 2 && v === m2) miss[k] = 2;
          else X[k] = v + r;
        }
      }
    }
    if (order > 0) {
      // undo spatial differencing over the non-missing values only
      let idx = [];
      if (miss) { for (let i = 0; i < nvals; i++) if (!miss[i]) idx.push(i); } else idx = null;
      const cnt = idx ? idx.length : nvals;
      const at = idx ? (i) => idx[i] : (i) => i;
      if (cnt > 0) {
        if (order === 1) {
          X[at(0)] = ival1;
          for (let i = 1; i < cnt; i++) X[at(i)] = X[at(i)] + minsd + X[at(i - 1)];
        } else if (order === 2) {
          X[at(0)] = ival1;
          if (cnt > 1) X[at(1)] = ival2;
          for (let i = 2; i < cnt; i++) X[at(i)] = X[at(i)] + minsd + 2 * X[at(i - 1)] - X[at(i - 2)];
        } else throw new Error("spatial differencing of order " + order + " is not supported");
      }
    }
    return { X, miss };
  }

  // ------------------------------------------------------------------ field decoding
  async function decodeValues(f, ctx, notes) {
    const b = f._bytes;
    if (f.edition === 2) {
      const s5 = f.sec5, t = s5.dataRepresentationTemplateNumber, nvals = s5.numberOfValues;
      if (f.sec6 && f.sec6._error) throw new Error("the bitmap section is not usable: " + f.sec6._error);
      const off = f.dataOff, end = f.dataEnd;
      const bscale = cpow(s5.binaryScaleFactor || 0, 2), dscale = cpow(-(s5.decimalScaleFactor || 0), 10), ref = s5.referenceValue;
      const scale = (X) => { const v = new Float64Array(X.length); for (let i = 0; i < X.length; i++) v[i] = (X[i] * bscale + ref) * dscale; return v; };
      const desc = `E=${s5.binaryScaleFactor}, D=${s5.decimalScaleFactor}, R=${fmtNum(ref)}, ${s5.bitsPerValue} bits`;
      let packed;
      if (t === 0 || t === 1 || t === 61) {
        packed = scale(unpackInts(b, off, end, s5.bitsPerValue, nvals));
        notes.push(`Decoded GRIB2 simple packing (template 5.${t}; ${desc}).`);
        if (t === 61) {
          const B = s5.preProcessingParameter;
          for (let i = 0; i < packed.length; i++) packed[i] = Math.exp(packed[i]) - B;
          notes.push("Applied the logarithmic pre-processing inverse (exp(v) - B).");
        }
      } else if (t === 2 || t === 3) {
        if (s5.bitsPerValue === 0 && s5.numberOfGroupsOfDataValues === 0) {
          packed = new Float64Array(nvals).fill((0 * bscale + ref) * dscale);
        } else {
          const { X, miss } = decodeComplex(b, off, end, s5, nvals);
          packed = scale(X);
          if (miss) {
            let c = 0; for (let i = 0; i < nvals; i++) if (miss[i]) { packed[i] = NaN; c++; }
            if (c) notes.push(`${c} values flagged missing by the complex-packing missing-value management were set to NaN.`);
          }
        }
        notes.push(`Decoded GRIB2 complex packing (template 5.${t}${t === 3 ? ", spatial differencing order " + s5.orderOfSpatialDifferencing : ""}; ${desc}).`);
      } else if (t === 4) {
        const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
        packed = new Float64Array(nvals);
        if (s5.precision === 1) { if (off + 4 * nvals > end) throw new Error("IEEE data section is truncated"); for (let i = 0; i < nvals; i++) packed[i] = dv.getFloat32(off + 4 * i, false); }
        else if (s5.precision === 2) { if (off + 8 * nvals > end) throw new Error("IEEE data section is truncated"); for (let i = 0; i < nvals; i++) packed[i] = dv.getFloat64(off + 8 * i, false); }
        else throw new Error("IEEE packing with precision code " + s5.precision + " (128-bit) is not supported");
        notes.push(`Decoded GRIB2 IEEE floating point data (template 5.4, ${s5.precision === 1 ? 32 : 64}-bit).`);
      } else if (t === 41 || t === 40010) {
        if (s5.bitsPerValue === 0 || end <= off) packed = new Float64Array(nvals).fill(ref * dscale);
        else {
          const X = await decodePng(b.subarray(off, end), ctx);
          if (X.length < nvals) throw new Error("the PNG image holds " + X.length + " values but " + nvals + " were expected");
          packed = scale(X.length === nvals ? X : X.subarray(0, nvals));
        }
        notes.push(`Decoded GRIB2 PNG packing (template 5.${t}; ${desc}).`);
      } else if (t === 40 || t === 40000) {
        if (s5.bitsPerValue === 0 || end <= off) packed = new Float64Array(nvals).fill(ref * dscale);
        else {
          const { values } = await decodeJpeg2000(b.subarray(off, end), ctx, nvals);
          packed = scale(values);
        }
        notes.push(`Decoded GRIB2 JPEG 2000 packing (template 5.${t}; ${desc}) with OpenJPEG (WebAssembly).`);
      } else if (t === 42) {
        if (s5.bitsPerValue === 0) packed = new Float64Array(nvals).fill(ref * dscale);
        else packed = scale(decodeCcsds(b, off, end, s5.bitsPerValue, s5.ccsdsBlockSize, s5.ccsdsRsi, s5.ccsdsFlags, nvals));
        notes.push(`Decoded GRIB2 CCSDS (AEC) packing (template 5.42; ${desc}).`);
      } else if (t === 50 || t === 51) {
        throw new Error("spherical harmonic (spectral) data, template 5." + t + ", is not supported; convert it to a grid with ecCodes or CDO first");
      } else if (t === 200) {
        throw new Error("run-length packing (template 5.200) is not supported");
      } else {
        throw new Error("data representation template 5." + t + " is not supported");
      }
      return packed;
    }
    // GRIB1
    const s4 = f.sec4, bo = f.bdsOff;
    if (s4.sphericalHarmonics) throw new Error("spherical harmonic (spectral) GRIB1 data is not supported; convert it to a grid with ecCodes or CDO first");
    if (s4.complexPacking) {
      return decodeGrib1SecondOrderFull(f, notes);
    }
    const npacked = f._npacked;
    const D = f.sec1.decimalScaleFactor;
    const bscale = cpow(s4.binaryScaleFactor, 2), dscale = cpow(-D, 10), ref = s4.referenceValue;
    const X = unpackInts(b, bo + 11, f.bdsEnd, s4.bitsPerValue, npacked);
    const v = new Float64Array(npacked);
    for (let i = 0; i < npacked; i++) v[i] = (X[i] * bscale + ref) * dscale;
    notes.push(`Decoded GRIB1 simple packing (E=${s4.binaryScaleFactor}, D=${D}, R=${fmtNum(ref)}, ${s4.bitsPerValue} bits).`);
    return v;
  }

  function decodeGrib1SecondOrderFull() {
    throw new Error("GRIB1 second-order (complex) packing is not supported in the browser; repack the file with ecCodes, e.g. grib_set -r -s packingType=grid_simple in.grib out.grib");
  }

  function applyBitmapG2(f, packed, npts, notes) {
    if (!f.bitmap) {
      if (packed.length !== npts) throw new Error(`the message has ${packed.length} packed values but the grid has ${npts} points`);
      return packed;
    }
    const b = f._bytes, off = f.bitmap.off;
    const out = new Float64Array(npts);
    let k = 0, missing = 0;
    for (let i = 0; i < npts; i++) {
      if ((b[off + (i >> 3)] >> (7 - (i & 7))) & 1) { out[i] = k < packed.length ? packed[k] : NaN; k++; }
      else { out[i] = NaN; missing++; }
    }
    if (k !== packed.length) notes.push(`Warning: bitmap has ${k} set points but ${packed.length} values were packed.`);
    notes.push(`Applied bitmap: ${missing} missing points set to NaN${f.sec6 && f.sec6.bitMapIndicator === 254 ? " (bitmap reused from an earlier field in the same message)" : ""}.`);
    return out;
  }

  // Reorder from scan order to [Nj, Ni] with row 0 = first row in "north to south" sense and columns west to east.
  function reorder(vals, Ni, Nj, scan) {
    const out = new Float64Array(Ni * Nj);
    const iNeg = scan & 0x80, jPos = scan & 0x40, jCons = scan & 0x20, alt = scan & 0x10;
    let k = 0;
    if (!jCons) {
      for (let r = 0; r < Nj; r++) {
        const rev = alt && (r & 1);
        const jo = jPos ? Nj - 1 - r : r;
        const base = jo * Ni;
        for (let c = 0; c < Ni; c++) {
          let i = rev ? Ni - 1 - c : c;
          if (iNeg) i = Ni - 1 - i;
          out[base + i] = vals[k++];
        }
      }
    } else {
      for (let c = 0; c < Ni; c++) {
        const rev = alt && (c & 1);
        const io = iNeg ? Ni - 1 - c : c;
        for (let r = 0; r < Nj; r++) {
          let j = rev ? Nj - 1 - r : r;
          if (jPos) j = Nj - 1 - j;
          out[j * Ni + io] = vals[k++];
        }
      }
    }
    return out;
  }

  function gridCoords(g) {
    const Ni = g._ni, Nj = g._nj, scan = g._scan;
    const iNeg = scan & 0x80, jPos = scan & 0x40;
    let lats = null, lons = null, note = null;
    // latitudes in scan order (j = 0 .. Nj-1)
    if (g._kind === "regular_ll" || g._kind === "rotated_ll") {
      lats = new Array(Nj);
      // interpolate between the first and last latitude (robust to rounded increments); fall back to the increment
      const span = g._lat2 - g._lat1;
      if (Nj > 1 && span !== 0 && isFinite(span)) for (let j = 0; j < Nj; j++) lats[j] = g._lat1 + span * j / (Nj - 1);
      else { const dj = g._dj > 0 ? g._dj : 0, sgn = jPos ? 1 : -1; for (let j = 0; j < Nj; j++) lats[j] = g._lat1 + sgn * j * dj; }
    } else if (g._kind === "regular_gg" || g._kind === "rotated_gg") {
      const all = gaussianLatitudes(g.N);
      const near = (x) => { let bi = 0, bd = Infinity; for (let i = 0; i < all.length; i++) { const d = Math.abs(all[i] - x); if (d < bd) { bd = d; bi = i; } } return bi; };
      const i1 = near(g._lat1);
      lats = new Array(Nj);
      const step = jPos ? -1 : 1; // the table runs north to south
      let ok = true;
      for (let j = 0; j < Nj; j++) { const ii = i1 + step * j; if (ii < 0 || ii >= all.length) { ok = false; break; } lats[j] = all[ii]; }
      if (!ok) { lats = null; note = "Could not match the Gaussian latitudes to the grid; latitude coordinates omitted."; }
    }
    if (g._kind === "regular_ll" || g._kind === "rotated_ll" || g._kind === "regular_gg" || g._kind === "rotated_gg") {
      let di = g._di;
      let lo1 = g._lon1, lo2 = g._lon2;
      if (!iNeg && lo2 < lo1) lo2 += 360;
      if (iNeg && lo2 > lo1) lo2 -= 360;
      lons = new Array(Ni);
      const span = lo2 - lo1;
      if (Ni > 1 && span !== 0 && isFinite(span)) for (let i = 0; i < Ni; i++) lons[i] = lo1 + span * i / (Ni - 1);
      else { const sgn = iNeg ? -1 : 1; if (!(di > 0)) di = 0; for (let i = 0; i < Ni; i++) lons[i] = lo1 + sgn * i * di; }
    }
    // to output order
    if (lats && jPos) lats.reverse();
    if (lons && iNeg) lons.reverse();
    if (lons) {
      for (let i = 0; i < Ni; i++) lons[i] = +lons[i].toFixed(9);
      if (lons[0] >= 360) for (let i = 0; i < Ni; i++) lons[i] -= 360;
    }
    if (lats) for (let j = 0; j < Nj; j++) lats[j] = +lats[j].toFixed(9);
    return { lats, lons, note };
  }

  // ------------------------------------------------------------------ labels
  function describeG2(f) {
    const s4 = f.sec4, key = `${f.discipline}.${s4.parameterCategory}.${s4.parameterNumber}`;
    let p = G2PARAM[key];
    let short = p ? p[0] : `param_${f.discipline}_${s4.parameterCategory}_${s4.parameterNumber}`;
    let name = p ? p[1] : `Parameter ${key} (discipline.category.number)`;
    const units = p ? p[2] : "";
    const lt = s4.typeOfFirstFixedSurface;
    const lv1 = scaled(s4.scaleFactorOfFirstFixedSurface, s4.scaledValueOfFirstFixedSurface);
    const lv2 = (s4.typeOfSecondFixedSurface !== undefined && s4.typeOfSecondFixedSurface !== 255) ? scaled(s4.scaleFactorOfSecondFixedSurface, s4.scaledValueOfSecondFixedSurface) : null;
    for (const sp of G2SPECIAL) if (sp[0] === key && sp[1] === lt && (sp[2] === null || sp[2] === lv1)) { short = sp[3]; name = sp[4]; break; }
    const L = G2LEVEL[lt];
    let levelText, levelValue = lv1, levelUnits = L ? L[2] : "";
    if (lt === undefined) levelText = "";
    else if (lt === 100 || lt === 108) { levelValue = lv1 === null ? null : lv1 / 100; levelUnits = "hPa"; levelText = `${fmtNum(levelValue)} hPa`; }
    else if (L && lv1 === null) levelText = L[1];
    else if (L) levelText = `${L[1]} ${fmtNum(lv1)}${L[2] ? " " + L[2] : ""}`;
    else levelText = `level type ${lt}` + (lv1 !== null ? ` value ${fmtNum(lv1)}` : "");
    if (lv2 !== null && lt !== 100) levelText += ` to ${fmtNum(lv2)}`;
    else if (lv2 !== null && lt === 100 && s4.typeOfSecondFixedSurface === 100) levelText = `${fmtNum(lv1 / 100)}-${fmtNum(lv2 / 100)} hPa`;
    const refMs = f.sec1 ? f.sec1._refMs : NaN;
    let validMs = null, step = "", stepType = "instant";
    if (s4.forecastTime !== undefined) {
      step = stepText(s4.forecastTime, s4.indicatorOfUnitOfTimeRange);
      validMs = addTime(refMs, s4.forecastTime, s4.indicatorOfUnitOfTimeRange);
    }
    if (s4._endMs !== undefined) {
      validMs = s4._endMs;
      stepType = STATPROC[s4.typeOfStatisticalProcessing] || "stat";
      if (s4.lengthOfTimeRange !== undefined && s4.indicatorOfUnitForTimeRange === s4.indicatorOfUnitOfTimeRange)
        step = `${s4.forecastTime}-${s4.forecastTime + s4.lengthOfTimeRange}${(TUNIT[s4.indicatorOfUnitOfTimeRange] || [0, 0, "?"])[2]}`;
    }
    const levelShort = L ? L[0] : (lt !== undefined ? "level" + lt : "");
    return { short, name, units, levelType: lt, levelTypeName: L ? L[1] : (lt !== undefined ? "type " + lt : ""), levelShort, levelValue, levelUnits, levelText, refMs, validMs, step, stepType };
  }
  function describeG1(f) {
    const s1 = f.sec1;
    let p = null;
    if (s1.centre === 98 && s1.gribTablesVersionNo === 128) p = G1ECMWF128[s1.indicatorOfParameter];
    if (!p && s1.gribTablesVersionNo <= 3 && s1.indicatorOfParameter < 128) p = G1WMO[s1.indicatorOfParameter];
    if (!p && s1.centre === 98 && s1.gribTablesVersionNo === 128) p = null;
    const short = p ? p[0] : `param_${s1.indicatorOfParameter}_t${s1.gribTablesVersionNo}`;
    const name = p ? p[1] : `Parameter ${s1.indicatorOfParameter} (table ${s1.gribTablesVersionNo}, centre ${s1.centre})`;
    const units = p ? p[2] : "";
    const lt = s1.indicatorOfTypeOfLevel, L = G1LEVEL[lt];
    let levelText, levelValue = null, levelUnits = L ? L[2] : "";
    if (G1LAYER.has(lt)) { levelValue = s1.topLevel; levelText = `${L ? L[1] : "layer type " + lt} ${s1.topLevel}-${s1.bottomLevel}${levelUnits ? " " + levelUnits : ""}`; }
    else if ([1, 2, 3, 4, 5, 6, 7, 8, 9, 102, 200, 201].includes(lt)) { levelValue = s1.level; levelText = L ? L[1] : "type " + lt; }
    else { levelValue = s1.level; levelText = `${L ? L[1] : "level type " + lt} ${s1.level}${levelUnits ? " " + levelUnits : ""}`; }
    if (lt === 100) levelText = `${s1.level} hPa`;
    const refMs = s1._refMs;
    let P1 = s1.P1, P2 = s1.P2, tri = s1.timeRangeIndicator;
    if (tri === 10) { P1 = s1.P1 * 256 + s1.P2; P2 = 0; }
    let step, stepType = "instant", validMs;
    if (G1TIMERANGE[tri]) { stepType = G1TIMERANGE[tri]; step = `${P1}-${P2}${(TUNIT1[s1.unitOfTimeRange] || [0, 0, "?"])[2]}`; validMs = addTime(refMs, P2, s1.unitOfTimeRange, TUNIT1); }
    else { step = stepText(P1, s1.unitOfTimeRange, TUNIT1); validMs = addTime(refMs, P1, s1.unitOfTimeRange, TUNIT1); }
    const levelShort = L ? L[0] : "level" + lt;
    return { short, name, units, levelType: lt, levelTypeName: L ? L[1] : "type " + lt, levelShort, levelValue, levelUnits, levelText, refMs, validMs, step, stepType };
  }

  function flatten(prefix, obj, out) {
    if (!obj) return;
    for (const k of Object.keys(obj)) {
      if (k[0] === "_") continue;
      const v = obj[k];
      if (v === undefined) continue;
      out[prefix + k] = (typeof v === "number" && !isFinite(v)) ? String(v) : v;
    }
  }

  function gridShape(f) {
    const g = f.edition === 2 ? f.sec3 : f.sec2;
    let npts;
    if (f.edition === 2) npts = g ? g.numberOfDataPoints : f.sec5.numberOfValues;
    else npts = g && g.numberOfDataPoints !== undefined ? g.numberOfDataPoints : f._npacked;
    const kind = g ? g._kind : "none";
    const rect = g && g._ni !== undefined && g._ni !== MISS32 && g._nj !== MISS32 && g._ni * g._nj === npts && g._ni > 0 && g._nj > 0;
    if (rect) {
      const ll = kind === "regular_ll" || kind === "regular_gg";
      const rot = kind === "rotated_ll" || kind === "rotated_gg";
      return { npts, shape: [g._nj, g._ni], dims: ll ? ["lat", "lon"] : rot ? ["rlat", "rlon"] : ["y", "x"], g, kind, rect: true };
    }
    return { npts, shape: [npts], dims: ["values"], g, kind, rect: false };
  }

  async function getFflate(ctx) {
    if (ctx && ctx.fflate) return await ctx.fflate();
    if (window.fflate) return window.fflate;
    throw new Error("the fflate library is not available to inflate PNG data");
  }

  function makeItem(f, index, nameCounts) {
    const d = f.edition === 2 ? describeG2(f) : describeG1(f);
    const gs = gridShape(f);
    const attrs = {
      edition: f.edition, messageNumber: f.msgIndex + 1, fieldInMessage: f.fieldInMsg + 1, offset: f.msgOffset, totalLength: f.msgLength,
      shortName: d.short, name: d.name, units: d.units, typeOfLevel: d.levelShort, levelType: d.levelType, levelTypeName: d.levelTypeName,
      level: d.levelValue, levelUnits: d.levelUnits, levelDescription: d.levelText,
      referenceTime: iso(d.refMs), validityTime: iso(d.validMs), step: d.step, stepType: d.stepType, gridType: gs.kind
    };
    if (f.edition === 2) {
      attrs.discipline = f.discipline;
      flatten("section1.", f.sec1, attrs);
      if (f.sec2len) attrs["section2.length"] = f.sec2len;
      flatten("section3.", f.sec3, attrs);
      if (f.sec3 && f.sec3._pl) attrs["section3.pl"] = f.sec3._pl.join(",");
      flatten("section4.", f.sec4, attrs);
      flatten("section5.", f.sec5, attrs);
      flatten("section6.", f.sec6, attrs);
      attrs.packingType = ({ 0: "grid_simple", 1: "grid_simple_matrix", 2: "grid_complex", 3: "grid_complex_spatial_differencing", 4: "grid_ieee",
        40: "grid_jpeg", 41: "grid_png", 42: "grid_ccsds", 50: "spectral_simple", 51: "spectral_complex", 61: "grid_simple_log_preprocessing", 200: "grid_run_length" })[f.sec5.dataRepresentationTemplateNumber] || ("template_5." + f.sec5.dataRepresentationTemplateNumber);
    } else {
      flatten("section1.", f.sec1, attrs);
      flatten("section2.", f.sec2, attrs);
      if (f.sec2 && f.sec2._pl) attrs["section2.pl"] = f.sec2._pl.join(",");
      flatten("section3.", f.sec3, attrs);
      flatten("section4.", f.sec4, attrs);
      attrs.packingType = f.sec4.sphericalHarmonics ? "spectral" : f.sec4.complexPacking ? "grid_second_order" : "grid_simple";
    }
    let base = `${d.short}_${d.levelShort}${d.levelValue !== null && d.levelValue !== undefined ? "_" + fmtNum(d.levelValue) : ""}${d.step ? "_" + d.step : ""}`.replace(/[^A-Za-z0-9_.\-]/g, "_");
    nameCounts[base] = (nameCounts[base] || 0) + 1;
    const label = `${d.short} - ${d.name}${d.units ? " [" + d.units + "]" : ""} | ${d.levelText || "no level"} | ref ${iso(d.refMs) || "?"}` +
      `${d.step ? " step " + d.step + (d.stepType !== "instant" ? " (" + d.stepType + ")" : "") : ""}${d.validMs !== null ? " valid " + iso(d.validMs) : ""} | #${index + 1} (GRIB${f.edition})`;
    return {
      kind: "dataset", id: "grib:" + index, name: base, label, shape: gs.shape, dims: gs.dims, dtype: "float64", units: d.units, attrs,
      isCoordinate: false, numeric: true, flipY: false,
      _f: f, _gs: gs, _d: d
    };
  }

  async function readItem(item, ctx) {
    const f = item._f, gs = item._gs;
    const notes = [];
    if (gs.npts > MAX_VALUES) throw new Error(`GRIB field #${item.id.slice(5) * 1 + 1} has ${gs.npts} values, which is too large for this browser tab. Use ecCodes or CDO.`);
    let vals;
    try {
      vals = await decodeValues(f, ctx, notes);
      if (f.edition === 2) vals = applyBitmapG2(f, vals, gs.npts, notes);
      else vals = applyBitmapG1(f, vals, gs.npts, notes);
    } catch (e) {
      throw new Error(`GRIB message ${f.msgIndex + 1}${f.edition === 2 && f.fieldInMsg ? " field " + (f.fieldInMsg + 1) : ""} (${item.name}): ${e.message}`);
    }
    let coords = gs.dims.map(() => null);
    if (gs.rect) {
      const g = gs.g, Ni = g._ni, Nj = g._nj;
      let grid = reorder(vals, Ni, Nj, g._scan);
      if (g._scan & 0xf0) notes.push(`Reordered from scanning mode 0x${g._scan.toString(16).padStart(2, "0")} so that row 0 is the ${gs.dims[0] === "lat" || gs.dims[0] === "rlat" ? "northernmost" : "top (first in the north-to-south sense)"} row and columns run west to east.`);
      if (g._scan & 0x0f) notes.push("Scanning-mode bits 5-8 (shifted or staggered rows) were ignored.");
      const c = gridCoords(g);
      if (c.lats && Nj > 1 && c.lats[0] < c.lats[Nj - 1]) {
        // grid declared in the opposite direction: flip so that row 0 is the northernmost
        const t = new Float64Array(grid.length);
        for (let j = 0; j < Nj; j++) t.set(grid.subarray((Nj - 1 - j) * Ni, (Nj - j) * Ni), j * Ni);
        grid = t; c.lats.reverse();
        notes.push("Flipped rows so that row 0 is the northernmost latitude.");
      }
      if (c.note) notes.push(c.note);
      coords = [c.lats, c.lons];
      if (gs.kind === "regular_gg" || gs.kind === "rotated_gg") notes.push(`Gaussian grid N${g.N}: latitudes computed as Gaussian quadrature latitudes.`);
      if (gs.kind === "rotated_ll" || gs.kind === "rotated_gg") notes.push(`Coordinates are in the rotated frame (south pole at lat ${fmtNum(g.latitudeOfSouthernPoleInDegrees)}, lon ${fmtNum(g.longitudeOfSouthernPoleInDegrees)}).`);
      if (!c.lats && !c.lons) notes.push(`Grid type ${gs.kind}: values are on projected ${Nj} x ${Ni} grid (y, x); geographic coordinates are not computed (see section 3 attributes).`);
      vals = grid;
    } else {
      notes.push(gs.kind.startsWith("reduced") ? `Reduced (quasi-regular) ${gs.kind === "reduced_gg" ? "Gaussian" : "lat/lon"} grid: values are given as a 1-D list in scanning order (row lengths are in the 'pl' attribute).`
        : `Grid type ${gs.kind}: values are given as a 1-D list in scanning order.`);
    }
    return { values: vals, shape: gs.shape.slice(), dims: gs.dims.slice(), coords, notes };
  }

  function applyBitmapG1(f, packed, npts, notes) {
    if (!f.sec3) return packed;
    if (f.sec3.tableReference !== 0) throw new Error("predefined GRIB1 bitmap " + f.sec3.tableReference + " is not supported");
    const b = f._bytes, off = f.sec3._off;
    const out = new Float64Array(npts);
    let k = 0, missing = 0;
    for (let i = 0; i < npts; i++) {
      if ((b[off + (i >> 3)] >> (7 - (i & 7))) & 1) { out[i] = k < packed.length ? packed[k] : NaN; k++; }
      else { out[i] = NaN; missing++; }
    }
    notes.push(`Applied bitmap: ${missing} missing points set to NaN.`);
    return out;
  }

  function grib1PackedCount(f) {
    const s4 = f.sec4;
    const g = f.sec2;
    if (f.sec3 && f.sec3.tableReference === 0) {
      const b = f._bytes, off = f.sec3._off, n = g && g.numberOfDataPoints !== undefined ? g.numberOfDataPoints : (f.sec3._len * 8 - f.sec3.numberOfUnusedBitsAtEndOfSection3);
      let c = 0; for (let i = 0; i < n; i++) if ((b[off + (i >> 3)] >> (7 - (i & 7))) & 1) c++;
      return c;
    }
    if (g && g.numberOfDataPoints !== undefined) return g.numberOfDataPoints;
    if (s4.bitsPerValue === 0) return 0;
    return Math.floor(((s4.section4Length - 11) * 8 - s4.unusedBitsInBinaryData) / s4.bitsPerValue);
  }

  // ------------------------------------------------------------------ reader
  R.grib = {
    extensions: [".grib", ".grb", ".grb2", ".grib2", ".grib1", ".grb1"],
    sniff(head) {
      if (!head) return false;
      const n = Math.min(head.length, 4096);
      for (let i = 0; i + 8 <= n; i++) {
        if (isGRIBAt(head, i) && (head[i + 7] === 1 || head[i + 7] === 2)) return true;
      }
      return false;
    },
    async read(file, ctx) {
      if (file.size > MAX_FILE) throw new Error(`This GRIB file is ${(file.size / 1048576).toFixed(0)} MB, which is too large for this browser tab. Use ecCodes (grib_copy) or CDO to split it first.`);
      const b = new Uint8Array(await file.arrayBuffer());
      const scan = scanMessages(b);
      if (!scan.fields.length) {
        throw new Error(scan.warnings.length ? "No readable GRIB messages: " + scan.warnings[0] : "This file does not contain any GRIB messages.");
      }
      const items = [], nameCounts = {};
      scan.fields.forEach((f, i) => {
        f._bytes = b;
        if (f.edition === 1) f._npacked = grib1PackedCount(f);
        const it = makeItem(f, i, nameCounts);
        items.push(it);
      });
      // make names unique
      const seen = {};
      for (const it of items) {
        if (nameCounts[it.name] > 1) { seen[it.name] = (seen[it.name] || 0) + 1; it.name = `${it.name}_${seen[it.name]}`; }
      }
      const out = items.map((it) => ({
        kind: it.kind, id: it.id, name: it.name, label: it.label, shape: it.shape, dims: it.dims, dtype: it.dtype, units: it.units,
        attrs: it.attrs, isCoordinate: false, numeric: true, flipY: false,
        read: () => readItem(it, ctx)
      }));
      const editions = [...new Set(scan.fields.map((f) => f.edition))].sort();
      const summary = items.slice(0, 2000).map((it) => ({
        id: it.id, name: it.name, edition: it.attrs.edition, shortName: it.attrs.shortName, level: it.attrs.levelDescription,
        referenceTime: it.attrs.referenceTime, validityTime: it.attrs.validityTime, step: it.attrs.step, gridType: it.attrs.gridType,
        packingType: it.attrs.packingType, shape: it.shape
      }));
      const metadata = {
        fileName: file.name, fileSize: file.size, messages: scan.messages, fields: items.length, editions,
        centres: [...new Set(scan.fields.map((f) => f.sec1 && f.sec1.centre))],
        referenceTimes: [...new Set(items.map((it) => it.attrs.referenceTime))].slice(0, 100),
        warnings: scan.warnings, fieldSummary: summary
      };
      const lines = [`GRIB file ${file.name}: ${scan.messages} message(s), ${items.length} field(s), edition(s) ${editions.join(", ")}`];
      for (const w of scan.warnings) lines.push("WARNING: " + w);
      for (const it of items.slice(0, 5000)) lines.push(`${it.id}  ${it.label}  shape=${it.shape.join("x")}  ${it.attrs.gridType}  ${it.attrs.packingType}`);
      return { format: "GRIB", metadata, headerText: lines.join("\n"), items: out };
    }
  };
})();
