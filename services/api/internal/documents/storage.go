package documents

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/minio/minio-go/v7"
	"github.com/minio/minio-go/v7/pkg/credentials"
	"github.com/wedeliver01/business-os/services/api/internal/platform/config"
)

// Storage keeps document bytes. Keys always start with the business id, and the API only ever
// builds keys itself, so a client can never name another tenant's object.
type Storage interface {
	Put(ctx context.Context, key string, data []byte, contentType string) error
	Get(ctx context.Context, key string) (io.ReadCloser, error)
	Delete(ctx context.Context, key string) error
}

func NewStorage(cfg config.Config) (Storage, error) {
	switch cfg.StorageDriver {
	case "s3":
		c, err := minio.New(cfg.S3Endpoint, &minio.Options{
			Creds: credentials.NewStaticV4(cfg.S3AccessKey, cfg.S3SecretKey, ""), Secure: cfg.S3UseSSL, Region: cfg.S3Region,
		})
		if err != nil {
			return nil, err
		}
		// Create the bucket on first start so a fresh deployment needs no manual step. Failing here
		// stops start-up, which is the honest outcome: uploads would fail anyway.
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		exists, err := c.BucketExists(ctx, cfg.S3Bucket)
		if err != nil {
			return nil, fmt.Errorf("object storage at %s: %w", cfg.S3Endpoint, err)
		}
		if !exists {
			if err := c.MakeBucket(ctx, cfg.S3Bucket, minio.MakeBucketOptions{Region: cfg.S3Region}); err != nil {
				return nil, fmt.Errorf("create bucket %s: %w", cfg.S3Bucket, err)
			}
		}
		return &s3Store{c: c, bucket: cfg.S3Bucket}, nil
	case "local", "":
		if err := os.MkdirAll(cfg.StorageDir, 0o750); err != nil {
			return nil, err
		}
		return &localStore{dir: cfg.StorageDir}, nil
	}
	return nil, fmt.Errorf("unknown STORAGE_DRIVER %q", cfg.StorageDriver)
}

type localStore struct{ dir string }

func (l *localStore) path(key string) (string, error) {
	if strings.Contains(key, "..") || strings.HasPrefix(key, "/") {
		return "", errors.New("invalid storage key")
	}
	return filepath.Join(l.dir, filepath.FromSlash(key)), nil
}

func (l *localStore) Put(_ context.Context, key string, data []byte, _ string) error {
	p, err := l.path(key)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(p), 0o750); err != nil {
		return err
	}
	return os.WriteFile(p, data, 0o640)
}

func (l *localStore) Get(_ context.Context, key string) (io.ReadCloser, error) {
	p, err := l.path(key)
	if err != nil {
		return nil, err
	}
	return os.Open(p)
}

func (l *localStore) Delete(_ context.Context, key string) error {
	p, err := l.path(key)
	if err != nil {
		return err
	}
	return os.Remove(p)
}

type s3Store struct {
	c      *minio.Client
	bucket string
}

func (s *s3Store) Put(ctx context.Context, key string, data []byte, contentType string) error {
	_, err := s.c.PutObject(ctx, s.bucket, key, bytes.NewReader(data), int64(len(data)), minio.PutObjectOptions{
		ContentType: contentType, ServerSideEncryption: nil,
	})
	return err
}

func (s *s3Store) Get(ctx context.Context, key string) (io.ReadCloser, error) {
	return s.c.GetObject(ctx, s.bucket, key, minio.GetObjectOptions{})
}

func (s *s3Store) Delete(ctx context.Context, key string) error {
	return s.c.RemoveObject(ctx, s.bucket, key, minio.RemoveObjectOptions{})
}
