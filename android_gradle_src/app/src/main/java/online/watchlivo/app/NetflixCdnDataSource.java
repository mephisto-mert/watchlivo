package online.watchlivo.app;

import android.net.Uri;
import android.util.Log;

import androidx.annotation.Nullable;
import androidx.annotation.OptIn;
import androidx.media3.common.C;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.datasource.BaseDataSource;
import androidx.media3.datasource.DataSource;
import androidx.media3.datasource.DataSpec;
import androidx.media3.datasource.HttpDataSource;

import java.io.EOFException;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.Socket;
import java.net.URL;
import java.util.Collections;
import java.util.List;
import java.util.Map;

import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;

/**
 * TLS 1.2 pinned HTTP DataSource for Netflix OpenConnect CDN (*.nflxvideo.net).
 * Preserves full Android system CA verification and HostnameVerifier while avoiding
 * Conscrypt/BoringSSL TLS 1.3 DECODE_ERROR (tls13_client.cc:129) on API 35-37 devices.
 */
@OptIn(markerClass = UnstableApi.class)
public final class NetflixCdnDataSource extends BaseDataSource {
    private static final String TAG = "WatchlivoExo";
    private static final int MAX_REDIRECTS = 5;

    public static final class Factory implements DataSource.Factory {
        private final String userAgent;
        private final int connectTimeoutMs;
        private final int readTimeoutMs;

        public Factory(String userAgent, int connectTimeoutMs, int readTimeoutMs) {
            this.userAgent = (userAgent != null && !userAgent.isEmpty())
                ? userAgent
                : "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36 Edg/134.0.0.0";
            this.connectTimeoutMs = connectTimeoutMs;
            this.readTimeoutMs = readTimeoutMs;
        }

        @Override
        public DataSource createDataSource() {
            return new NetflixCdnDataSource(userAgent, connectTimeoutMs, readTimeoutMs);
        }
    }

    private static final class Tls12SSLSocketFactory extends SSLSocketFactory {
        private static final String[] PREFERRED_TLS = new String[]{"TLSv1.3", "TLSv1.2"};
        private final SSLSocketFactory delegate;

        Tls12SSLSocketFactory() {
            SSLSocketFactory base;
            try {
                SSLContext ctx = SSLContext.getInstance("TLS");
                ctx.init(null, null, null);
                base = ctx.getSocketFactory();
            } catch (Exception e) {
                base = (SSLSocketFactory) SSLSocketFactory.getDefault();
            }
            this.delegate = base;
        }

        private static Socket forceTls12(Socket s) {
            if (s instanceof SSLSocket) {
                SSLSocket ssl = (SSLSocket) s;
                String[] supported = ssl.getSupportedProtocols();
                java.util.List<String> enabled = new java.util.ArrayList<>();
                for (String pref : PREFERRED_TLS) {
                    for (String sup : supported) {
                        if (pref.equals(sup)) {
                            enabled.add(pref);
                            break;
                        }
                    }
                }
                if (!enabled.isEmpty()) {
                    ssl.setEnabledProtocols(enabled.toArray(new String[0]));
                }
            }
            return s;
        }

        @Override public String[] getDefaultCipherSuites() { return delegate.getDefaultCipherSuites(); }
        @Override public String[] getSupportedCipherSuites() { return delegate.getSupportedCipherSuites(); }
        @Override public Socket createSocket() throws IOException { return forceTls12(delegate.createSocket()); }
        @Override public Socket createSocket(Socket s, String host, int port, boolean autoClose) throws IOException { return forceTls12(delegate.createSocket(s, host, port, autoClose)); }
        @Override public Socket createSocket(String host, int port) throws IOException { return forceTls12(delegate.createSocket(host, port)); }
        @Override public Socket createSocket(String host, int port, InetAddress localHost, int localPort) throws IOException { return forceTls12(delegate.createSocket(host, port, localHost, localPort)); }
        @Override public Socket createSocket(InetAddress host, int port) throws IOException { return forceTls12(delegate.createSocket(host, port)); }
        @Override public Socket createSocket(InetAddress address, int port, InetAddress localAddress, int localPort) throws IOException { return forceTls12(delegate.createSocket(address, port, localAddress, localPort)); }
    }

    private static final Tls12SSLSocketFactory TLS12_FACTORY = new Tls12SSLSocketFactory();

    private final String userAgent;
    private final int connectTimeoutMs;
    private final int readTimeoutMs;

    @Nullable private DataSpec dataSpec;
    @Nullable private HttpURLConnection connection;
    @Nullable private InputStream inputStream;
    private boolean opened;
    private long bytesToRead;
    private long bytesRead;

    public NetflixCdnDataSource(String userAgent, int connectTimeoutMs, int readTimeoutMs) {
        super(true);
        this.userAgent = userAgent;
        this.connectTimeoutMs = connectTimeoutMs;
        this.readTimeoutMs = readTimeoutMs;
    }

    @Override
    public long open(DataSpec dataSpec) throws HttpDataSource.HttpDataSourceException {
        this.dataSpec = dataSpec;
        this.bytesRead = 0;
        this.bytesToRead = 0;
        transferInitializing(dataSpec);

        String hostForLog = safeHost(dataSpec.uri);
        HttpURLConnection conn;
        try {
            conn = openWithRedirects(dataSpec);
        } catch (IOException e) {
            Log.e(TAG, "CDN open failed host=" + hostForLog + " err=" + e.getMessage(), e);
            throw HttpDataSource.HttpDataSourceException.createForIOException(
                e, dataSpec, HttpDataSource.HttpDataSourceException.TYPE_OPEN);
        }

        this.connection = conn;
        int responseCode;
        try {
            responseCode = conn.getResponseCode();
        } catch (IOException e) {
            closeConnectionQuietly();
            Log.e(TAG, "CDN responseCode failed host=" + hostForLog + " err=" + e.getMessage(), e);
            throw HttpDataSource.HttpDataSourceException.createForIOException(
                e, dataSpec, HttpDataSource.HttpDataSourceException.TYPE_OPEN);
        }

        if (responseCode < 200 || responseCode > 299) {
            Map<String, List<String>> headers = conn.getHeaderFields();
            closeConnectionQuietly();
            Log.e(TAG, "CDN HTTP " + responseCode + " host=" + safeHost(conn.getURL()));
            throw new HttpDataSource.InvalidResponseCodeException(
                responseCode, null, null, headers != null ? headers : Collections.emptyMap(),
                dataSpec, new byte[0]);
        }

        long contentLength = parseContentLength(conn);
        if (dataSpec.length != C.LENGTH_UNSET) {
            bytesToRead = dataSpec.length;
        } else if (contentLength != C.LENGTH_UNSET) {
            bytesToRead = contentLength;
        } else {
            bytesToRead = C.LENGTH_UNSET;
        }

        try {
            inputStream = conn.getInputStream();
        } catch (IOException e) {
            closeConnectionQuietly();
            throw new HttpDataSource.HttpDataSourceException(
                e, dataSpec, androidx.media3.common.PlaybackException.ERROR_CODE_IO_UNSPECIFIED,
                HttpDataSource.HttpDataSourceException.TYPE_OPEN);
        }

        opened = true;
        transferStarted(dataSpec);
        return bytesToRead;
    }

    private HttpURLConnection openWithRedirects(DataSpec spec) throws IOException {
        URL url = new URL(spec.uri.toString());
        long position = spec.position;
        long length = spec.length;
        for (int redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
            HttpURLConnection c = null;
            int code;
            boolean isHttps = "https".equalsIgnoreCase(url.getProtocol());
            try {
                c = openAttempt(url, position, length, isHttps);
                code = c.getResponseCode();
            } catch (IOException tls12Err) {
                if (c != null) {
                    try { c.disconnect(); } catch (Exception ignored) {}
                }
                if (!isHttps) {
                    throw tls12Err;
                }
                Log.w(TAG, "CDN TLS 1.2 failed host=" + safeHost(url) + " (" + tls12Err.getMessage() + "), retrying default system TLS...");
                c = openAttempt(url, position, length, false);
                try {
                    code = c.getResponseCode();
                } catch (IOException defaultTlsErr) {
                    try { c.disconnect(); } catch (Exception ignored) {}
                    throw defaultTlsErr;
                }
            }
            if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                String loc = c.getHeaderField("Location");
                c.disconnect();
                if (loc == null || loc.isEmpty()) {
                    throw new IOException("Redirect without Location header");
                }
                url = new URL(url, loc);
                continue;
            }
            return c;
        }
        throw new IOException("Too many redirects (> " + MAX_REDIRECTS + ")");
    }

    private HttpURLConnection openAttempt(URL url, long position, long length, boolean pinTls12) throws IOException {
        HttpURLConnection c = (HttpURLConnection) url.openConnection();
        c.setConnectTimeout(connectTimeoutMs);
        c.setReadTimeout(readTimeoutMs);
        c.setInstanceFollowRedirects(false);
        c.setUseCaches(false);
        c.setRequestMethod("GET");
        if (pinTls12 && c instanceof HttpsURLConnection) {
            ((HttpsURLConnection) c).setSSLSocketFactory(TLS12_FACTORY);
        }
        c.setRequestProperty("User-Agent", userAgent);
        c.setRequestProperty("Accept", "*/*");
        c.setRequestProperty("Accept-Encoding", "identity");
        if (position > 0 || length != C.LENGTH_UNSET) {
            StringBuilder range = new StringBuilder("bytes=").append(position).append('-');
            if (length != C.LENGTH_UNSET) {
                range.append(position + length - 1);
            }
            c.setRequestProperty("Range", range.toString());
        }
        return c;
    }

    @Override
    public int read(byte[] buffer, int offset, int length) throws HttpDataSource.HttpDataSourceException {
        if (length == 0) return 0;
        if (bytesToRead != C.LENGTH_UNSET) {
            long remaining = bytesToRead - bytesRead;
            if (remaining == 0) return C.RESULT_END_OF_INPUT;
            length = (int) Math.min(length, remaining);
        }
        if (inputStream == null) return C.RESULT_END_OF_INPUT;
        try {
            int read = inputStream.read(buffer, offset, length);
            if (read == -1) {
                if (bytesToRead != C.LENGTH_UNSET && bytesRead < bytesToRead) {
                    throw new EOFException("Premature EOF at " + bytesRead + "/" + bytesToRead);
                }
                return C.RESULT_END_OF_INPUT;
            }
            bytesRead += read;
            bytesTransferred(read);
            return read;
        } catch (IOException e) {
            throw HttpDataSource.HttpDataSourceException.createForIOException(
                e, dataSpec != null ? dataSpec : new DataSpec(Uri.EMPTY),
                HttpDataSource.HttpDataSourceException.TYPE_READ);
        }
    }

    @Override
    @Nullable
    public Uri getUri() {
        if (connection != null && connection.getURL() != null) {
            return Uri.parse(connection.getURL().toString());
        }
        return dataSpec != null ? dataSpec.uri : null;
    }

    @Override
    public Map<String, List<String>> getResponseHeaders() {
        return connection != null && connection.getHeaderFields() != null
            ? connection.getHeaderFields()
            : Collections.emptyMap();
    }

    @Override
    public void close() throws HttpDataSource.HttpDataSourceException {
        try {
            if (inputStream != null) {
                try {
                    inputStream.close();
                } catch (IOException e) {
                    throw new HttpDataSource.HttpDataSourceException(
                        e, dataSpec != null ? dataSpec : new DataSpec(Uri.EMPTY),
                        androidx.media3.common.PlaybackException.ERROR_CODE_IO_UNSPECIFIED,
                        HttpDataSource.HttpDataSourceException.TYPE_CLOSE);
                }
            }
        } finally {
            inputStream = null;
            closeConnectionQuietly();
            if (opened) {
                opened = false;
                transferEnded();
            }
        }
    }

    private void closeConnectionQuietly() {
        if (connection != null) {
            try { connection.disconnect(); } catch (Exception ignored) {}
            connection = null;
        }
    }

    private static long parseContentLength(HttpURLConnection conn) {
        String lenHdr = conn.getHeaderField("Content-Length");
        if (lenHdr != null && !lenHdr.isEmpty()) {
            try {
                long cl = Long.parseLong(lenHdr.trim());
                if (cl >= 0) return cl;
            } catch (NumberFormatException ignored) {}
        }
        String rangeHdr = conn.getHeaderField("Content-Range");
        if (rangeHdr != null && !rangeHdr.isEmpty()) {
            int dash = rangeHdr.indexOf('-');
            int slash = rangeHdr.indexOf('/');
            int sp = rangeHdr.indexOf(' ');
            if (dash > sp && slash > dash) {
                try {
                    long start = Long.parseLong(rangeHdr.substring(sp + 1, dash).trim());
                    long end = Long.parseLong(rangeHdr.substring(dash + 1, slash).trim());
                    long len = (end - start) + 1;
                    if (len >= 0) return len;
                } catch (NumberFormatException ignored) {}
            }
        }
        return C.LENGTH_UNSET;
    }

    private static String safeHost(@Nullable Uri u) {
        return (u != null && u.getHost() != null) ? u.getHost() : "unknown";
    }

    private static String safeHost(@Nullable URL u) {
        return (u != null && u.getHost() != null) ? u.getHost() : "unknown";
    }
}
