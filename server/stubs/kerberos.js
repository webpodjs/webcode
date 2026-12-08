'use strict';
// No Kerberos in the browser: proxy authentication with it is not available.
const unavailable = () => Promise.reject(Object.assign(new Error('Kerberos is not available'), { code: 'ENOTSUP' }));
exports.initializeClient = unavailable;
exports.initializeServer = unavailable;
exports.principalDetails = unavailable;
exports.checkPassword = unavailable;
exports.GSS_C_MUTUAL_FLAG = 2;
exports.GSS_MECH_OID_KRB5 = 9;
exports.GSS_MECH_OID_SPNEGO = 6;
