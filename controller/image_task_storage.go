package controller

import (
	"bufio"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/service"
)

func imageTaskIDValid(id string) bool {
	value, ok := strings.CutPrefix(id, "task_")
	if !ok || len(value) != 32 {
		return false
	}
	for _, ch := range value {
		if !(ch >= '0' && ch <= '9' || ch >= 'a' && ch <= 'z' || ch >= 'A' && ch <= 'Z') {
			return false
		}
	}
	return true
}

func imageTaskDirectory(id string) string {
	if !imageTaskIDValid(id) {
		return ""
	}
	return filepath.Join(common.GetEnvOrDefaultString("IMAGE_TASK_DATA_DIR", "image-tasks"), id)
}

func imageTaskResultPath(id, lease string, index int) string {
	dir := imageTaskDirectory(id)
	if dir == "" || len(lease) != 26 || strings.IndexFunc(lease, func(ch rune) bool {
		return !(ch >= 'A' && ch <= 'Z' || ch >= '2' && ch <= '7')
	}) >= 0 {
		return ""
	}
	return filepath.Join(dir, fmt.Sprintf("result-%s-%03d.bin", lease, index))
}

func imageTaskByteLimit() int64 {
	limit := constant.MaxFileDownloadMB
	if limit <= 0 {
		limit = 64
	}
	return int64(limit) << 20
}

// saveImageTaskInput writes the body before the database makes the task
// visible. The worker opens only directories referenced by a committed job.
func saveImageTaskInput(id string, input imageTaskInput, body io.Reader) error {
	dir := imageTaskDirectory(id)
	if dir == "" {
		return errors.New("invalid image task ID")
	}
	if err := os.MkdirAll(filepath.Dir(dir), 0o700); err != nil {
		return err
	}
	if err := os.Mkdir(dir, 0o700); err != nil {
		return err
	}
	metadata, err := common.Marshal(input)
	if err == nil && int64(len(metadata)) > 4*imageTaskByteLimit() {
		err = common.ErrRequestBodyTooLarge
	}
	if err == nil {
		err = writeImageTaskFile(filepath.Join(dir, "input.json"), strings.NewReader(string(metadata)), 4*imageTaskByteLimit())
	}
	if err == nil {
		if body == nil {
			body = strings.NewReader("")
		}
		err = writeImageTaskFile(filepath.Join(dir, "request.bin"), body, imageTaskByteLimit())
	}
	if err != nil {
		_ = os.RemoveAll(dir)
	}
	return err
}

func discardImageTaskInput(id string) {
	if dir := imageTaskDirectory(id); dir != "" {
		_ = os.Remove(filepath.Join(dir, "input.json"))
		_ = os.Remove(filepath.Join(dir, "request.bin"))
		_ = os.Remove(dir)
	}
}

func writeImageTaskFile(path string, source io.Reader, limit int64) error {
	if path == "" {
		return errors.New("invalid image task file path")
	}
	file, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	size, err := io.Copy(file, io.LimitReader(source, limit+1))
	if err == nil && size > limit {
		err = common.ErrRequestBodyTooLarge
	}
	if err == nil {
		err = file.Sync()
	}
	if closeErr := file.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		_ = os.Remove(path)
	}
	return err
}

// storeImageTaskArtifact materializes each upstream image on the private
// volume. Its name is scoped to the worker lease that wrote it.
func storeImageTaskArtifact(ctx context.Context, taskID, lease string, index int, encoded, upstreamURL string, budget int64) (string, int64, error) {
	var source io.Reader
	if encoded != "" {
		source = base64.NewDecoder(base64.StdEncoding, strings.NewReader(encoded))
	} else {
		resp, err := service.DoDownloadRequestContext(ctx, upstreamURL)
		if err != nil {
			return "", 0, err
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK || resp.ContentLength > budget {
			return "", 0, errors.New("upstream image content unavailable")
		}
		source = resp.Body
	}
	reader := bufio.NewReader(source)
	sniff, err := reader.Peek(512)
	if err != nil && !errors.Is(err, io.EOF) {
		return "", 0, err
	}
	mediaType := http.DetectContentType(sniff)
	switch mediaType {
	case "image/png", "image/jpeg", "image/webp", "image/gif", "image/avif", "image/bmp":
	default:
		return "", 0, errors.New("unsupported image task artifact type")
	}
	path := imageTaskResultPath(taskID, lease, index)
	if err := writeImageTaskFile(path, reader, budget); err != nil {
		return "", 0, err
	}
	stat, err := os.Stat(path)
	if err != nil {
		return "", 0, err
	}
	return mediaType, stat.Size(), nil
}
