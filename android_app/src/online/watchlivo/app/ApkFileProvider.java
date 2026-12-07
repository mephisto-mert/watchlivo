package online.watchlivo.app;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;

import java.io.File;
import java.io.FileNotFoundException;
import java.io.IOException;

public class ApkFileProvider extends ContentProvider {
    public static final String AUTHORITY = "online.watchlivo.app.apkprovider";

    public static Uri getUriForFile(Context ctx, File file) {
        return Uri.parse("content://" + AUTHORITY + "/updates/" + Uri.encode(file.getName()));
    }

    private File resolveSafeFile(Uri uri) throws FileNotFoundException {
        Context ctx = getContext();
        if (ctx == null || uri == null) {
            throw new FileNotFoundException("Invalid context or URI");
        }
        String last = uri.getLastPathSegment();
        if (last == null || last.trim().isEmpty()) {
            throw new FileNotFoundException("Missing file segment");
        }
        File baseDir = new File(ctx.getFilesDir(), "updates");
        File target = new File(baseDir, last);
        try {
            String baseCanon = baseDir.getCanonicalPath();
            String targetCanon = target.getCanonicalPath();
            if (!targetCanon.startsWith(baseCanon + File.separator)) {
                throw new FileNotFoundException("Path traversal blocked");
            }
        } catch (IOException e) {
            throw new FileNotFoundException("Canonical resolution failed");
        }
        if (!target.exists() || !target.isFile()) {
            throw new FileNotFoundException("APK file not found: " + target.getName());
        }
        return target;
    }

    @Override
    public boolean onCreate() {
        return true;
    }

    @Override
    public Cursor query(Uri uri, String[] projection, String selection, String[] selectionArgs, String sortOrder) {
        File file;
        try {
            file = resolveSafeFile(uri);
        } catch (FileNotFoundException e) {
            return null;
        }
        if (projection == null) {
            projection = new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE};
        }
        String[] cols = new String[projection.length];
        Object[] vals = new Object[projection.length];
        int i = 0;
        for (String col : projection) {
            if (OpenableColumns.DISPLAY_NAME.equals(col)) {
                cols[i] = OpenableColumns.DISPLAY_NAME;
                vals[i++] = file.getName();
            } else if (OpenableColumns.SIZE.equals(col)) {
                cols[i] = OpenableColumns.SIZE;
                vals[i++] = Long.valueOf(file.length());
            }
        }
        String[] finalCols = new String[i];
        Object[] finalVals = new Object[i];
        System.arraycopy(cols, 0, finalCols, 0, i);
        System.arraycopy(vals, 0, finalVals, 0, i);
        MatrixCursor cursor = new MatrixCursor(finalCols, 1);
        cursor.addRow(finalVals);
        return cursor;
    }

    @Override
    public String getType(Uri uri) {
        return "application/vnd.android.package-archive";
    }

    @Override
    public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        File file = resolveSafeFile(uri);
        return ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY);
    }

    @Override
    public Uri insert(Uri uri, ContentValues values) {
        throw new UnsupportedOperationException("Read-only ApkFileProvider");
    }

    @Override
    public int delete(Uri uri, String selection, String[] selectionArgs) {
        return 0;
    }

    @Override
    public int update(Uri uri, ContentValues values, String selection, String[] selectionArgs) {
        return 0;
    }
}
